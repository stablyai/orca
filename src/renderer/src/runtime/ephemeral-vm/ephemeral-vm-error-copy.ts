import { translate } from '@/i18n/i18n'
import {
  EPHEMERAL_VM_FAILURE_COPY as EN,
  type EphemeralVmFailure,
  type EphemeralVmFailureCode
} from '../../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'
import type { EphemeralVmRuntimeRecord } from '../../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'

type Params = Record<string, string | number>

function text(params: Params | undefined, name: string): string | null {
  const value = params?.[name]
  return typeof value === 'string' ? value : null
}

function num(params: Params | undefined, name: string): number | null {
  const value = params?.[name]
  return typeof value === 'number' ? value : null
}

// null = required param missing; caller shows the host's English `error`.
const COPY: Record<EphemeralVmFailureCode, (params: Params | undefined) => string | null> = {
  repoNotFound: (p) => {
    const repoId = text(p, 'repoId')
    return repoId === null
      ? null
      : translate('ephemeralVm.errors.repoNotFound', EN.repoNotFound, { repoId })
  },
  remoteRepoUnsupported: () =>
    translate('ephemeralVm.errors.remoteRepoUnsupported', EN.remoteRepoUnsupported),
  recipeNotFound: (p) => {
    const recipeId = text(p, 'recipeId')
    return recipeId === null
      ? null
      : translate('ephemeralVm.errors.recipeNotFound', EN.recipeNotFound, { recipeId })
  },
  runtimeNotFound: (p) => {
    const runtimeId = text(p, 'runtimeId')
    return runtimeId === null
      ? null
      : translate('ephemeralVm.errors.runtimeNotFound', EN.runtimeNotFound, { runtimeId })
  },
  runtimeRepoMissing: (p) => {
    const runtimeId = text(p, 'runtimeId')
    return runtimeId === null
      ? null
      : translate('ephemeralVm.errors.runtimeRepoMissing', EN.runtimeRepoMissing, { runtimeId })
  },
  provisionCancelled: () =>
    translate('ephemeralVm.errors.provisionCancelled', EN.provisionCancelled),
  provisionInterrupted: () =>
    translate('ephemeralVm.errors.provisionInterrupted', EN.provisionInterrupted),
  startRefUnresolved: (p) => {
    const ref = text(p, 'ref')
    return ref === null
      ? null
      : translate('ephemeralVm.errors.startRefUnresolved', EN.startRefUnresolved, { ref })
  },
  defaultStartRefUnresolved: () =>
    translate('ephemeralVm.errors.defaultStartRefUnresolved', EN.defaultStartRefUnresolved),
  recipeExited: (p) => {
    const exitCode = num(p, 'exitCode')
    return exitCode === null
      ? null
      : translate('ephemeralVm.errors.recipeExited', EN.recipeExited, { exitCode })
  },
  recipeExitedWithoutCode: () =>
    translate('ephemeralVm.errors.recipeExitedWithoutCode', EN.recipeExitedWithoutCode),
  recipeResultMissing: () =>
    translate('ephemeralVm.errors.recipeResultMissing', EN.recipeResultMissing),
  recipeResultNotJsonObject: () =>
    translate('ephemeralVm.errors.recipeResultNotJsonObject', EN.recipeResultNotJsonObject),
  recipeResultPairingCodeInvalid: () =>
    translate(
      'ephemeralVm.errors.recipeResultPairingCodeInvalid',
      EN.recipeResultPairingCodeInvalid
    ),
  recipeResultProjectRootNotAbsolute: () =>
    translate(
      'ephemeralVm.errors.recipeResultProjectRootNotAbsolute',
      EN.recipeResultProjectRootNotAbsolute
    ),
  provisionedRootResultRequired: () =>
    translate('ephemeralVm.errors.provisionedRootResultRequired', EN.provisionedRootResultRequired),
  provisionedRootNotConfigured: () =>
    translate('ephemeralVm.errors.provisionedRootNotConfigured', EN.provisionedRootNotConfigured),
  suspendExited: (p) => {
    const exitCode = num(p, 'exitCode')
    return exitCode === null
      ? null
      : translate('ephemeralVm.errors.suspendExited', EN.suspendExited, { exitCode })
  },
  suspendExitedWithoutCode: () =>
    translate('ephemeralVm.errors.suspendExitedWithoutCode', EN.suspendExitedWithoutCode),
  resumeExited: (p) => {
    const exitCode = num(p, 'exitCode')
    return exitCode === null
      ? null
      : translate('ephemeralVm.errors.resumeExited', EN.resumeExited, { exitCode })
  },
  resumeExitedWithoutCode: () =>
    translate('ephemeralVm.errors.resumeExitedWithoutCode', EN.resumeExitedWithoutCode),
  recipeTimedOut: (p) => {
    const mode = text(p, 'mode')
    const timeout = text(p, 'timeout')
    return mode === null || timeout === null
      ? null
      : translate('ephemeralVm.errors.recipeTimedOut', EN.recipeTimedOut, { mode, timeout })
  },
  destroyExited: (p) => {
    const exitCode = num(p, 'exitCode')
    return exitCode === null
      ? null
      : translate('ephemeralVm.errors.destroyExited', EN.destroyExited, { exitCode })
  },
  destroyExitedWithoutCode: () =>
    translate('ephemeralVm.errors.destroyExitedWithoutCode', EN.destroyExitedWithoutCode),
  destroyFailed: () => translate('ephemeralVm.errors.destroyFailed', EN.destroyFailed),
  destroyDisabled: () => translate('ephemeralVm.errors.destroyDisabled', EN.destroyDisabled),
  cleanupStopped: () => translate('ephemeralVm.errors.cleanupStopped', EN.cleanupStopped),
  cleanupInterrupted: () =>
    translate('ephemeralVm.errors.cleanupInterrupted', EN.cleanupInterrupted),
  sshTargetRemoveFailed: () =>
    translate('ephemeralVm.errors.sshTargetRemoveFailed', EN.sshTargetRemoveFailed),
  cloudPlanRequired: () => translate('ephemeralVm.errors.cloudPlanRequired', EN.cloudPlanRequired),
  cloudConcurrencyLimit: () =>
    translate('ephemeralVm.errors.cloudConcurrencyLimit', EN.cloudConcurrencyLimit),
  cloudSignInRequired: () =>
    translate('ephemeralVm.errors.cloudSignInRequired', EN.cloudSignInRequired),
  cloudDeleteNotConfirmed: () =>
    translate('ephemeralVm.errors.cloudDeleteNotConfirmed', EN.cloudDeleteNotConfirmed),
  cloudUnavailable: () => translate('ephemeralVm.errors.cloudUnavailable', EN.cloudUnavailable),
  cloudGithubNotConnected: () =>
    translate('ephemeralVm.errors.cloudGithubNotConnected', EN.cloudGithubNotConnected),
  cloudNoGithubRemote: () =>
    translate('ephemeralVm.errors.cloudNoGithubRemote', EN.cloudNoGithubRemote),
  cloudCloneFailed: () => translate('ephemeralVm.errors.cloudCloneFailed', EN.cloudCloneFailed),
  cloudMultiRepoGithubNotConnected: () =>
    translate(
      'ephemeralVm.errors.cloudMultiRepoGithubNotConnected',
      EN.cloudMultiRepoGithubNotConnected
    ),
  cloudMultiRepoUnavailable: () =>
    translate('ephemeralVm.errors.cloudMultiRepoUnavailable', EN.cloudMultiRepoUnavailable),
  cloudMultiRepoNotGithub: () =>
    translate('ephemeralVm.errors.cloudMultiRepoNotGithub', EN.cloudMultiRepoNotGithub)
}

function isEphemeralVmFailureCode(code: string): code is EphemeralVmFailureCode {
  return Object.hasOwn(COPY, code)
}

/** Localized text for a coded failure; uncoded, unknown, or incomplete codes show the host's English. */
export function ephemeralVmErrorText(failure: EphemeralVmFailure): string {
  const code = failure.errorCode
  if (!code || !isEphemeralVmFailureCode(code)) {
    return failure.error
  }
  return COPY[code](failure.errorParams) ?? failure.error
}

export function ephemeralVmCleanupErrorText(
  runtime: Pick<
    EphemeralVmRuntimeRecord,
    'cleanupLastError' | 'cleanupLastErrorCode' | 'cleanupLastErrorParams'
  >
): string | null {
  if (!runtime.cleanupLastError) {
    return null
  }
  return ephemeralVmErrorText({
    error: runtime.cleanupLastError,
    errorCode: runtime.cleanupLastErrorCode,
    errorParams: runtime.cleanupLastErrorParams
  })
}
