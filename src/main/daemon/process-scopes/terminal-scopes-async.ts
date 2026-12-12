import { access, constants } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { userManagerEnvAsync } from './daemon-cgroup-scope-async'
import {
  buildTerminalScopeProbePlan,
  CGROUP_ROOT,
  SYSTEM_BIN_DIRS,
  type ResolveTerminalScopesBaseInput,
  type ScopeCommandResult,
  type TerminalScopeResolution
} from './terminal-scopes'

type AsyncRunner = (
  program: string,
  args: string[],
  env: NodeJS.ProcessEnv
) => Promise<ScopeCommandResult>

const defaultAsyncRunner: AsyncRunner = (program, args, env) =>
  runProcess({ program, args, env, timeoutMs: 1_500 })

async function findSystemFirstExecutableAsync(
  name: string,
  path: string | undefined
): Promise<string | null> {
  for (const dir of [...SYSTEM_BIN_DIRS, ...(path ?? '').split(delimiter)].filter(isAbsolute)) {
    try {
      await access(join(dir, name), constants.X_OK)
      return join(dir, name)
    } catch {}
  }
  return null
}

async function hasUnifiedCgroupAsync(): Promise<boolean> {
  try {
    await access(join(CGROUP_ROOT, 'cgroup.controllers'))
    return true
  } catch {
    return false
  }
}

export type ResolveTerminalScopesAsyncInput = Omit<
  ResolveTerminalScopesBaseInput,
  'findExecutable' | 'unifiedCgroup'
> & {
  run?: AsyncRunner
}

/** Async sibling of resolveTerminalScopes so daemon startup can overlap systemd-run probes with socket bind. */
export async function resolveTerminalScopesAsync(
  input: ResolveTerminalScopesAsyncInput
): Promise<TerminalScopeResolution> {
  const isLinuxScoped =
    input.platform === 'linux' && Boolean(input.daemonScope) && (await hasUnifiedCgroupAsync())
  const [systemdRun, envBinary, managerEnv] = isLinuxScoped
    ? await Promise.all([
        findSystemFirstExecutableAsync('systemd-run', input.env.PATH),
        findSystemFirstExecutableAsync('env', input.env.PATH),
        userManagerEnvAsync(input.env)
      ])
    : [null, null, input.env]
  const prepared = buildTerminalScopeProbePlan({
    env: input.env,
    platform: input.platform,
    daemonScope: input.daemonScope,
    unifiedCgroup: isLinuxScoped,
    systemdRun,
    envBinary,
    managerEnv,
    setWindowsLimit: input.setWindowsLimit
  })
  if (prepared.kind === 'resolved') {
    return prepared.resolution
  }
  const { plan } = prepared
  const run = input.run ?? defaultAsyncRunner
  try {
    const created = await run('busctl', plan.sliceArgs, plan.managerEnv)
    if (created.code !== 0 || created.timedOut) {
      return plan.off('slice_unavailable', created.timedOut)
    }
    let probeTimedOut = false
    for (const properties of plan.candidates) {
      const probe = await run(plan.systemdRun, plan.probeArgs(properties), plan.managerEnv)
      const resolved = plan.parseProbe(properties, probe)
      if (resolved) {
        return resolved
      }
      probeTimedOut ||= probe.timedOut
      if (probe.timedOut) {
        break
      }
    }
    await run('systemctl', ['--user', '--no-block', 'stop', plan.slice], plan.managerEnv)
    return plan.off('slice_unavailable', probeTimedOut)
  } catch {
    return plan.off('slice_unavailable')
  }
}
