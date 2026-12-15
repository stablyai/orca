import { runProcess } from '@orca/process-host'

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

export type EnsureBoundTerminalSliceResult =
  | { ok: true; created: boolean }
  | { ok: false; timedOut: boolean }

function showBindingArgs(slice: string, boundScope: string): string[] {
  return ['--user', 'show', '--all', '-p', 'Id,BindsTo,ActiveState,Job', slice, boundScope]
}

function unitProperties(stdout: string, id: string): string[] | undefined {
  return stdout
    .trim()
    .split('\n\n')
    .map((block) => block.split('\n'))
    .find((lines) => lines.includes(`Id=${id}`))
}

// A unit can still be active while a queued stop waits for the old PTYs to drain.
function hasStateWithoutJob(unit: string[] | undefined, state: 'active' | 'inactive'): boolean {
  return !!unit && unit.includes(`ActiveState=${state}`) && unit.includes('Job=')
}

export async function canReuseTerminalHost(
  slice: string,
  hostScope: string,
  managerEnv: NodeJS.ProcessEnv,
  run: TerminalScopeAsyncRunner = defaultTerminalScopeAsyncRunner
): Promise<boolean> {
  const shown = await run('systemctl', showBindingArgs(slice, hostScope), managerEnv)
  if (shown.code !== 0 || shown.timedOut) {
    throw new Error(`Unable to check terminal host scope ${hostScope}`)
  }
  const host = unitProperties(shown.stdout, hostScope)
  const bound = unitProperties(shown.stdout, slice)
  // An unused host may have no slice yet. The controller will create it when binding.
  return (
    hasStateWithoutJob(host, 'active') &&
    (hasStateWithoutJob(bound, 'active') || hasStateWithoutJob(bound, 'inactive'))
  )
}

function checkExistingBinding(
  shown: TerminalScopeCommandResult,
  slice: string,
  boundScope: string
): EnsureBoundTerminalSliceResult {
  if (shown.code !== 0 || shown.timedOut) {
    return { ok: false, timedOut: shown.timedOut }
  }
  const bound = unitProperties(shown.stdout, slice)
  const binding = bound?.find((line) => line.startsWith('BindsTo='))
  return hasStateWithoutJob(bound, 'active') &&
    binding?.slice('BindsTo='.length).split(/\s+/).includes(boundScope) &&
    hasStateWithoutJob(unitProperties(shown.stdout, boundScope), 'active')
    ? { ok: true, created: false }
    : { ok: false, timedOut: false }
}

/** Sync variant for pre-readiness daemon startup only. */
export function ensureBoundTerminalSlice(
  slice: string,
  boundScope: string,
  managerEnv: NodeJS.ProcessEnv,
  run: TerminalScopeRunner
): EnsureBoundTerminalSliceResult {
  try {
    const created = run('busctl', startTransientSliceArgs(slice, boundScope), managerEnv)
    if (created.code === 0 && !created.timedOut) {
      return { ok: true, created: true }
    }
    if (created.timedOut) {
      return { ok: false, timedOut: true }
    }
    const shown = run('systemctl', showBindingArgs(slice, boundScope), managerEnv)
    return checkExistingBinding(shown, slice, boundScope)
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
    const shown = await run('systemctl', showBindingArgs(slice, boundScope), managerEnv)
    return checkExistingBinding(shown, slice, boundScope)
  } catch {
    return { ok: false, timedOut: false }
  }
}
