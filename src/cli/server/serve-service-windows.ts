import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  clearServeSupervisorBrake,
  readServeSupervisorBrake
} from '../runtime/serve/supervision/serve-supervisor-brake'
import type { ServeServiceSpec } from '../runtime/serve/supervision/serve-service-unit'
import type { ServeServiceRun } from '../../shared/remote-runtime/serve-supervisor/serve-service-unit-removal'
import type { ServeServiceStatus } from './serve-service'
import { stopWindowsServeTask } from './serve-service-windows-stop'
import {
  enableWindowsTaskIfItFails,
  powershell,
  readWindowsTaskState
} from './serve-service-windows-task'

export type WindowsServeTaskSpec = Extract<ServeServiceSpec, { manager: 'schtasks' }>

async function schtasks(run: ServeServiceRun, args: string[]): Promise<void> {
  const result = await run(windowsSystem32Binary('schtasks.exe'), args)
  if (result.code !== 0) {
    throw new RuntimeClientError(
      'service_manager_failed',
      `\`schtasks ${args.join(' ')}\` failed: ${result.out.trim() || `exit ${String(result.code)}`}`
    )
  }
}

/** whoami's `DOMAIN\user`: in an SSH session USERDOMAIN can name a workgroup that holds no such account. */
export async function windowsServeTaskUser(
  run: ServeServiceRun,
  env: NodeJS.ProcessEnv
): Promise<string> {
  const result = await run(windowsSystem32Binary('whoami.exe'), [])
  const full = result.code === 0 ? result.out.trim() : ''
  // A name outside the console code page comes back mangled; the environment has it whole.
  if (/^[^\\\r\n]+\\[^\\\r\n]+$/.test(full) && !full.includes('\uFFFD')) {
    return full
  }
  const name = env.USERNAME ?? ''
  const domain = env.USERDOMAIN ?? env.COMPUTERNAME ?? ''
  return domain && name ? `${domain}\\${name}` : name
}

/**
 * An elevated install (an administrator's SSH session) creates the profile folder owned by Administrators, and the
 * task's unelevated server then cannot restrict the folder to its user and refuses to start.
 */
async function ownProfileFolder(
  run: ServeServiceRun,
  userDataPath: string,
  user: string
): Promise<string | null> {
  await mkdir(userDataPath, { recursive: true })
  // Setting an owner needs elevation even when it would not change, so a folder the user owns is left alone.
  const owned = await powershell(
    run,
    `(Get-Acl -LiteralPath '${userDataPath.replaceAll("'", "''")}').GetOwner([Security.Principal.SecurityIdentifier]).Value -eq [Security.Principal.WindowsIdentity]::GetCurrent().User.Value`
  )
  if (owned.code === 0 && owned.out.trim() === 'True') {
    return null
  }
  const result = await run(windowsSystem32Binary('icacls.exe'), [userDataPath, '/setowner', user])
  return result.code === 0
    ? null
    : `Could not make ${user} the owner of ${userDataPath}; an install from an elevated shell can.`
}

/**
 * A task registered from an elevated shell is the administrators', and its own user may only read it: a later
 * reinstall from that user's normal shell would fail after the old server had already stopped.
 */
async function grantTaskToItsUser(run: ServeServiceRun, name: string): Promise<string | null> {
  const result = await powershell(
    run,
    [
      '$s = New-Object -ComObject Schedule.Service; $s.Connect()',
      `$t = $s.GetFolder('\\').GetTask('${name}')`,
      '$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
      '$sd = $t.GetSecurityDescriptor(4)',
      'if ($sd -notlike "*;FA;;;$sid)*") { $t.SetSecurityDescriptor($sd.Insert($sd.IndexOf(\'(\'), "(A;;FA;;;$sid)"), 0) }'
    ].join('; ')
  )
  return result.code === 0
    ? null
    : `The task's user could not be given rights on it: ${result.out.trim().slice(0, 200)}`
}

/** Registers the task and starts it; a reinstall first stops the old task's server, leaving the terminal daemon. */
export async function installWindowsServeTask(
  spec: WindowsServeTaskSpec,
  run: ServeServiceRun,
  userDataPath: string
): Promise<Record<string, unknown>> {
  const notes = [await ownProfileFolder(run, userDataPath, spec.user)]
  await stopWindowsServeTask(spec, run, userDataPath)
  await enableWindowsTaskIfItFails(run, spec.name, async () => {
    await mkdir(dirname(spec.unitPath), { recursive: true })
    // schtasks reads task XML as UTF-16.
    await writeFile(spec.unitPath, `\uFEFF${spec.content}`, 'utf16le')
    const script = spec.launchScript.path
    const previous = await readFile(script).catch(() => null)
    // In place before /Create, which registers the task enabled; the old task is disabled until then.
    await writeFile(`${script}.new`, spec.launchScript.content)
    await rename(`${script}.new`, script)
    try {
      await schtasks(run, ['/Create', '/TN', spec.name, '/XML', spec.unitPath, '/F'])
    } catch (error) {
      // A refused registration leaves the old task, which must keep the script it had.
      if (previous) {
        await writeFile(script, previous)
      }
      throw error
    }
    // Reinstalling retries a supervisor stopped by the crash-loop brake.
    clearServeSupervisorBrake(userDataPath)
  })
  notes.push(await grantTaskToItsUser(run, spec.name))
  await schtasks(run, ['/Run', '/TN', spec.name])
  const said = notes.filter((note) => note !== null)
  return {
    installed: true,
    manager: spec.manager,
    name: spec.name,
    unitPath: spec.unitPath,
    logPath: spec.logPath,
    ...(said.length > 0 ? { notes: said } : {})
  }
}

export async function readWindowsServeTaskStatus(
  spec: WindowsServeTaskSpec,
  run: ServeServiceRun,
  userDataPath: string
): Promise<ServeServiceStatus> {
  const state = await readWindowsTaskState(run, spec.name)
  const base = {
    installed: existsSync(spec.unitPath),
    manager: spec.manager,
    name: spec.name,
    unitPath: spec.unitPath,
    pid: null,
    gaveUp: readServeSupervisorBrake(userDataPath)?.gaveUp?.reason ?? null
  }
  return state === null
    ? { ...base, verdict: 'unverifiable', detail: 'Task Scheduler did not answer' }
    : { ...base, verdict: state === 'Running' ? 'live' : 'exited', detail: state }
}

/** Stops the server as a reinstall does, then removes the task and its files. */
export async function removeWindowsServeTask(
  spec: WindowsServeTaskSpec,
  run: ServeServiceRun,
  userDataPath: string
): Promise<Record<string, unknown>> {
  await stopWindowsServeTask(spec, run, userDataPath)
  let removed = false
  await enableWindowsTaskIfItFails(run, spec.name, async () => {
    const deleted = await run(windowsSystem32Binary('schtasks.exe'), [
      '/Delete',
      '/TN',
      spec.name,
      '/F'
    ])
    removed = deleted.code === 0
    // The files go only once the task is known to be gone: an unanswered query leaves that unknown.
    if (!removed && (await readWindowsTaskState(run, spec.name)) !== 'not registered') {
      throw new RuntimeClientError(
        'service_manager_failed',
        `\`schtasks /Delete /TN ${spec.name} /F\` failed: ${deleted.out.trim() || `exit ${String(deleted.code)}`}`
      )
    }
  })
  await rm(spec.unitPath, { force: true })
  await rm(spec.launchScript.path, { force: true })
  return {
    removed,
    manager: spec.manager,
    name: spec.name,
    unitPath: spec.unitPath
  }
}
