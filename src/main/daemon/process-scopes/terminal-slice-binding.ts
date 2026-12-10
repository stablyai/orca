import { runProcess, runProcessSync } from '@orca/process-host'

export type TerminalScopeCommandResult = {
  code: number | null
  timedOut: boolean
  stdout: string
}

export type TerminalScopeRunner = (
  program: string,
  args: string[],
  env: NodeJS.ProcessEnv
) => TerminalScopeCommandResult

export type TerminalScopeAsyncRunner = (
  program: string,
  args: string[],
  env: NodeJS.ProcessEnv
) => Promise<TerminalScopeCommandResult>

const USER_MANAGER_TIMEOUT_MS = 1_500

// Bound synchronous user-manager calls within the launcher's pre-readiness startup wait.
export const defaultTerminalScopeRunner: TerminalScopeRunner = (program, args, env) =>
  runProcessSync({ program, args, env, timeoutMs: USER_MANAGER_TIMEOUT_MS })

export const defaultTerminalScopeAsyncRunner: TerminalScopeAsyncRunner = (program, args, env) =>
  runProcess({
    program,
    args,
    env,
    timeoutMs: USER_MANAGER_TIMEOUT_MS,
    maxOutputBytes: 64 * 1024
  })

function startTransientSliceArgs(slice: string, boundScope: string): string[] {
  return [
    '--user',
    'call',
    'org.freedesktop.systemd1',
    '/org/freedesktop/systemd1',
    'org.freedesktop.systemd1.Manager',
    'StartTransientUnit',
    'ssa(sv)a(sa(sv))',
    slice,
    'fail',
    '2',
    'BindsTo',
    'as',
    '1',
    boundScope,
    'After',
    'as',
    '1',
    boundScope,
    '0'
  ]
}

function hasExpectedBinding(stdout: string, boundScope: string): boolean {
  const line = stdout.split('\n').find((entry) => entry.startsWith('BindsTo='))
  const boundUnits = line ? line.slice('BindsTo='.length).trim().split(/\s+/) : []
  return boundUnits.includes(boundScope)
}

export type EnsureBoundTerminalSliceResult =
  | { ok: true; created: boolean }
  | { ok: false; timedOut: boolean }

/** Sync variant for pre-readiness daemon startup only. */
export function ensureBoundTerminalSlice(
  slice: string,
  boundScope: string,
  managerEnv: NodeJS.ProcessEnv,
  run: TerminalScopeRunner = defaultTerminalScopeRunner
): EnsureBoundTerminalSliceResult {
  try {
    const created = run('busctl', startTransientSliceArgs(slice, boundScope), managerEnv)
    if (created.code === 0 && !created.timedOut) {
      return { ok: true, created: true }
    }
    if (created.timedOut) {
      return { ok: false, timedOut: true }
    }
    // Re-creating an existing slice fails as already loaded; confirm its binding before reusing.
    const shown = run('systemctl', ['--user', 'show', '-p', 'BindsTo', slice], managerEnv)
    if (shown.code === 0 && !shown.timedOut && hasExpectedBinding(shown.stdout, boundScope)) {
      return { ok: true, created: false }
    }
    return { ok: false, timedOut: shown.timedOut }
  } catch {
    return { ok: false, timedOut: false }
  }
}

/** Non-blocking variant for runtime host-scope binding after daemon startup. */
export async function ensureBoundTerminalSliceAsync(
  slice: string,
  boundScope: string,
  managerEnv: NodeJS.ProcessEnv,
  run: TerminalScopeAsyncRunner = defaultTerminalScopeAsyncRunner
): Promise<EnsureBoundTerminalSliceResult> {
  try {
    const created = await run('busctl', startTransientSliceArgs(slice, boundScope), managerEnv)
    if (created.code === 0 && !created.timedOut) {
      return { ok: true, created: true }
    }
    if (created.timedOut) {
      return { ok: false, timedOut: true }
    }
    // Re-creating an existing slice fails as already loaded; confirm its binding before reusing.
    const shown = await run('systemctl', ['--user', 'show', '-p', 'BindsTo', slice], managerEnv)
    if (shown.code === 0 && !shown.timedOut && hasExpectedBinding(shown.stdout, boundScope)) {
      return { ok: true, created: false }
    }
    return { ok: false, timedOut: shown.timedOut }
  } catch {
    return { ok: false, timedOut: false }
  }
}
