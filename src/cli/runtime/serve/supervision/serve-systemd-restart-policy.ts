import { mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { homedir } from 'node:os'
import {
  listInstalledServeServiceUnits,
  runServeServiceManager,
  serveSystemdRestartPolicyPath
} from '../../../../shared/remote-runtime/serve-supervisor/serve-service-unit-removal'
import { RuntimeClientError } from '../../connection/types'

const RESTART_POLICY = '[Service]\nRestartPreventExitStatus=78\n'

function property(output: string, name: string): string {
  return new RegExp(`^${name}=(.*)$`, 'm').exec(output)?.[1] ?? ''
}

function preventsConfigurationRestart(output: string): boolean {
  return property(output, 'RestartPreventExitStatus').split(/\s+/).includes('78')
}

async function sameUnitPath(fragmentPath: string, unitPath: string): Promise<boolean> {
  try {
    const [fragment, installed] = await Promise.all([realpath(fragmentPath), realpath(unitPath)])
    return fragment === installed
  } catch {
    return false
  }
}

async function writeRestartPolicy(unitPath: string): Promise<void> {
  const policyPath = serveSystemdRestartPolicyPath(unitPath)
  try {
    if ((await readFile(policyPath, 'utf8')) === RESTART_POLICY) {
      return
    }
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw error
    }
  }
  await mkdir(dirname(policyPath), { recursive: true })
  const temporary = `${policyPath}.orca-restart-policy-${process.pid}`
  try {
    await writeFile(temporary, RESTART_POLICY, { flag: 'wx', mode: 0o644 })
    await rename(temporary, policyPath)
  } finally {
    await rm(temporary, { force: true })
  }
}

/** Upgrade the running installed unit before a configuration refusal can reach systemd. */
export async function ensureServeSystemdRestartPolicy(): Promise<void> {
  if (process.platform !== 'linux' || !process.env.INVOCATION_ID) {
    return
  }
  for (const unit of await listInstalledServeServiceUnits('linux', homedir())) {
    const state = await runServeServiceManager('systemctl', [
      '--user',
      'show',
      unit.name,
      '--property=MainPID,FragmentPath,RestartPreventExitStatus'
    ])
    if (
      state.code !== 0 ||
      Number(property(state.out, 'MainPID')) !== process.pid ||
      !(await sameUnitPath(property(state.out, 'FragmentPath'), unit.unitPath))
    ) {
      continue
    }
    if (preventsConfigurationRestart(state.out)) {
      return
    }
    try {
      await writeRestartPolicy(unit.unitPath)
      const reload = await runServeServiceManager('systemctl', ['--user', 'daemon-reload'])
      if (reload.code !== 0) {
        throw new Error(reload.out.trim() || 'systemctl --user daemon-reload failed')
      }
      const loaded = await runServeServiceManager('systemctl', [
        '--user',
        'show',
        unit.name,
        '--property=RestartPreventExitStatus'
      ])
      if (loaded.code !== 0 || !preventsConfigurationRestart(loaded.out)) {
        throw new Error('systemd did not load the configuration-refusal restart policy')
      }
      return
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      process.stderr.write(`[serve] Could not update ${unit.name}: ${detail}\n`)
      // An explicit stop prevents the old on-failure policy from retrying this initialization.
      const stop = await runServeServiceManager('systemctl', [
        '--user',
        'stop',
        '--no-block',
        unit.name
      ])
      throw new RuntimeClientError(
        'service_manager_failed',
        `Could not update ${unit.name}: ${detail}. ${stop.code === 0 ? 'Requested that the service stop.' : `Stop it manually with systemctl --user stop ${unit.name}; the stop request failed: ${stop.out.trim()}`}`
      )
    }
  }
}
