// Resumed stale holders must prove their generation on-host before every step, preventing writes or release under a successor's fence.
import { AsyncLocalStorage } from 'node:async_hooks'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { isSshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'
import { installLockFenceStatement } from '../install/install-lock/remote-install-lock-holder-commands'

export const ORCAD_FENCE_OWNER_FILENAME = '.orca-fence-owner'
export const ORCAD_FENCE_LOST_MARKER = '__ORCAD_FENCE_LOST__'
/** EX_TEMPFAIL: this superseded generation cannot retry its step. */
export const ORCAD_FENCE_LOST_EXIT = 75

export type OrcadFence = { lockDir: string; token: string; flockBacked?: boolean }

const scope = new AsyncLocalStorage<OrcadFence>()

export function runWithOrcadFence<T>(fence: OrcadFence, run: () => Promise<T>): Promise<T> {
  return scope.run(fence, run)
}

export function currentOrcadFence(): OrcadFence | null {
  return scope.getStore() ?? null
}

export class OrcadFenceLostError extends Error {
  constructor() {
    super(
      'Another Orca desktop took over this host’s server, so this one left it alone. Try connecting again.'
    )
    this.name = 'OrcadFenceLostError'
  }
}

export function posixOrcadFenceOwnedTest(fence: OrcadFence): string {
  const owner = quotePosixShell(
    `${fence.lockDir.replace(/\/+$/u, '')}/${ORCAD_FENCE_OWNER_FILENAME}`
  )
  return `[ "$(cat ${owner} 2>/dev/null)" = ${quotePosixShell(fence.token)} ]`
}

export function posixOrcadFenceGuard(fence: OrcadFence, options?: { lock?: boolean }): string {
  const displaced = `{ echo ${ORCAD_FENCE_LOST_MARKER}; exit ${ORCAD_FENCE_LOST_EXIT}; }`
  return fence.flockBacked && options?.lock !== false
    ? installLockFenceStatement(
        fence.lockDir,
        { fileName: ORCAD_FENCE_OWNER_FILENAME, token: fence.token },
        displaced
      )
    : `${posixOrcadFenceOwnedTest(fence)} || ${displaced};`
}

/** For a change sent outside `execOrcadRemote`; without a fence the command stays as it is. */
export async function runUnderOrcadFence(
  fence: OrcadFence | undefined,
  command: string,
  run: (command: string) => Promise<string>
): Promise<string> {
  if (!fence) {
    return run(command)
  }
  try {
    return await run(`${posixOrcadFenceGuard(fence)} ${command}`)
  } catch (error) {
    throw isOrcadFenceLost(error) ? new OrcadFenceLostError() : error
  }
}

/** Use exit status and stdout; error messages quote commands containing the marker even when no guard failed. */
export function isOrcadFenceLost(error: unknown): boolean {
  if (!isSshCommandExitError(error)) {
    return false
  }
  // `powershell -Command` reports any nonzero native exit as 1.
  const exited = error.exitCode === ORCAD_FENCE_LOST_EXIT || error.exitCode === 1
  return exited && error.stdout.trim().split(/\r?\n/u).at(-1) === ORCAD_FENCE_LOST_MARKER
}
