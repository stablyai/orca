/** Reasons known where a WSL host failure is raised; imports no SSH code, so the gate can use it. */
import type { WslHostAddResult } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { WslHostAddRefusalCode } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import type {
  WslHostFailedStep,
  WslHostFailureReason
} from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-reason'

const BY_ADD_KIND: Partial<
  Record<Extract<WslHostAddResult, { ok: false }>['kind'], WslHostFailureReason>
> = {
  'unsupported-wsl1': 'distro_unsupported',
  'unsupported-distro': 'distro_unsupported',
  'distro-stopped': 'distro_stopped',
  deferred: 'update_waiting',
  disabled: 'switched_off',
  'ssh-managed': 'ssh_managed',
  'already-added': 'already_added',
  'server-files-missing': 'server_files_missing'
}

const BY_ADD_CODE: Partial<Record<string, WslHostFailureReason>> = {
  notRegistered: 'distro_missing',
  distroListUnavailable: 'wsl_not_ready',
  distroUnverifiable: 'wsl_not_ready'
} satisfies Partial<Record<WslHostAddRefusalCode, WslHostFailureReason>>

// Beside the error, not on it: a `cause` would change how retry ladders read the error.
const noted = new WeakMap<object, WslHostFailureReason>()
const failedSteps = new WeakMap<object, WslHostFailedStep>()

/** Keeps the reason of an error whose type no longer says it. */
export function noteWslHostFailure<E extends Error>(error: E, reason: WslHostFailureReason): E {
  noted.set(error, reason)
  return error
}

export function notedWslHostFailure(error: object): WslHostFailureReason | undefined {
  return noted.get(error)
}

/** The first note stays: it is the more exact one. */
export function noteWslHostFailedStep(error: unknown, step: WslHostFailedStep): void {
  if (error instanceof Error && !failedSteps.has(error)) {
    failedSteps.set(error, step)
  }
}

export function failedStepOf(error: unknown): { failedStep?: WslHostFailedStep } {
  const failedStep = error instanceof Error ? failedSteps.get(error) : undefined
  return failedStep ? { failedStep } : {}
}

export function wslHostAddFailureReason(
  result: Extract<WslHostAddResult, { ok: false }>
): WslHostFailureReason {
  return (
    result.failureReason ??
    (result.errorCode ? BY_ADD_CODE[result.errorCode] : undefined) ??
    BY_ADD_KIND[result.kind] ??
    'other'
  )
}
