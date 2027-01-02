import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  EPHEMERAL_VM_FAILURE_COPY as EN,
  type EphemeralVmFailure,
  type EphemeralVmFailureCode
} from '#shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'
import type { EphemeralVmRuntimeRecord } from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'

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
const COPY: Record<
  EphemeralVmFailureCode,
  (t: Translate, params: Params | undefined) => string | null
> = {
  repoNotFound: (t, p) => {
    const repoId = text(p, 'repoId')
    return repoId === null
      ? null
      : t('ephemeralVm.errors.repoNotFound', EN.repoNotFound, { repoId })
  },
  remoteRepoUnsupported: (t) =>
    t('ephemeralVm.errors.remoteRepoUnsupported', EN.remoteRepoUnsupported),
  orcaYamlParseFailed: (t) =>
    t(
      'auto.components.settings.RepositoryHooksSection.623e0c9f31',
      EN.orcaYamlParseFailed
    ).replaceAll('`', ''),
  recipeNotFound: (t, p) => {
    const recipeId = text(p, 'recipeId')
    return recipeId === null
      ? null
      : t('ephemeralVm.errors.recipeNotFound', EN.recipeNotFound, { recipeId })
  },
  recipeTrustMismatch: (t, p) => {
    const recipeId = text(p, 'recipeId')
    return recipeId === null
      ? null
      : t('ephemeralVm.errors.recipeTrustMismatch', EN.recipeTrustMismatch, { recipeId })
  },
  runtimeNotFound: (t, p) => {
    const runtimeId = text(p, 'runtimeId')
    return runtimeId === null
      ? null
      : t('ephemeralVm.errors.runtimeNotFound', EN.runtimeNotFound, { runtimeId })
  },
  runtimeRepoMissing: (t, p) => {
    const runtimeId = text(p, 'runtimeId')
    return runtimeId === null
      ? null
      : t('ephemeralVm.errors.runtimeRepoMissing', EN.runtimeRepoMissing, { runtimeId })
  },
  provisionCancelled: (t) => t('ephemeralVm.errors.provisionCancelled', EN.provisionCancelled),
  provisionInterrupted: (t) =>
    t('ephemeralVm.errors.provisionInterrupted', EN.provisionInterrupted),
  startRefUnresolved: (t, p) => {
    const ref = text(p, 'ref')
    return ref === null
      ? null
      : t('ephemeralVm.errors.startRefUnresolved', EN.startRefUnresolved, { ref })
  },
  defaultStartRefUnresolved: (t) =>
    t('ephemeralVm.errors.defaultStartRefUnresolved', EN.defaultStartRefUnresolved),
  recipeExited: (t, p) => {
    const exitCode = num(p, 'exitCode')
    return exitCode === null
      ? null
      : t('ephemeralVm.errors.recipeExited', EN.recipeExited, { exitCode })
  },
  recipeExitedWithoutCode: (t) =>
    t('ephemeralVm.errors.recipeExitedWithoutCode', EN.recipeExitedWithoutCode),
  recipeResultMissing: (t) => t('ephemeralVm.errors.recipeResultMissing', EN.recipeResultMissing),
  recipeResultNotJsonObject: (t) =>
    t('ephemeralVm.errors.recipeResultNotJsonObject', EN.recipeResultNotJsonObject),
  recipeResultPairingCodeInvalid: (t) =>
    t('ephemeralVm.errors.recipeResultPairingCodeInvalid', EN.recipeResultPairingCodeInvalid),
  recipeResultProjectRootNotAbsolute: (t) =>
    t(
      'ephemeralVm.errors.recipeResultProjectRootNotAbsolute',
      EN.recipeResultProjectRootNotAbsolute
    ),
  provisionedRootResultRequired: (t) =>
    t('ephemeralVm.errors.provisionedRootResultRequired', EN.provisionedRootResultRequired),
  provisionedRootNotConfigured: (t) =>
    t('ephemeralVm.errors.provisionedRootNotConfigured', EN.provisionedRootNotConfigured),
  suspendExited: (t, p) => {
    const exitCode = num(p, 'exitCode')
    return exitCode === null
      ? null
      : t('ephemeralVm.errors.suspendExited', EN.suspendExited, { exitCode })
  },
  suspendExitedWithoutCode: (t) =>
    t('ephemeralVm.errors.suspendExitedWithoutCode', EN.suspendExitedWithoutCode),
  sleepActiveChat: (t) => t('ephemeralVm.errors.sleepActiveChat', EN.sleepActiveChat),
  sleepUnsavedEdits: (t) => t('ephemeralVm.errors.sleepUnsavedEdits', EN.sleepUnsavedEdits),
  beforeSuspendRefused: (t, p) => {
    const reason = text(p, 'reason')
    return reason === null
      ? null
      : t('ephemeralVm.errors.beforeSuspendRefused', EN.beforeSuspendRefused, { reason })
  },
  beforeSuspendExited: (t, p) => {
    const exitCode = num(p, 'exitCode')
    return exitCode === null
      ? null
      : t('ephemeralVm.errors.beforeSuspendExited', EN.beforeSuspendExited, { exitCode })
  },
  beforeSuspendExitedWithoutCode: (t) =>
    t('ephemeralVm.errors.beforeSuspendExitedWithoutCode', EN.beforeSuspendExitedWithoutCode),
  beforeSuspendTimedOut: (t, p) => {
    const timeout = text(p, 'timeout')
    return timeout === null
      ? null
      : t('ephemeralVm.errors.beforeSuspendTimedOut', EN.beforeSuspendTimedOut, { timeout })
  },
  beforeSuspendCancelled: (t) =>
    t('ephemeralVm.errors.beforeSuspendCancelled', EN.beforeSuspendCancelled),
  beforeSuspendSpawnFailed: (t, p) => {
    const reason = text(p, 'reason')
    return reason === null
      ? null
      : t('ephemeralVm.errors.beforeSuspendSpawnFailed', EN.beforeSuspendSpawnFailed, { reason })
  },
  resumeExited: (t, p) => {
    const exitCode = num(p, 'exitCode')
    return exitCode === null
      ? null
      : t('ephemeralVm.errors.resumeExited', EN.resumeExited, { exitCode })
  },
  resumeExitedWithoutCode: (t) =>
    t('ephemeralVm.errors.resumeExitedWithoutCode', EN.resumeExitedWithoutCode),
  recipeTimedOut: (t, p) => {
    const mode = text(p, 'mode')
    const timeout = text(p, 'timeout')
    return mode === null || timeout === null
      ? null
      : t('ephemeralVm.errors.recipeTimedOut', EN.recipeTimedOut, { mode, timeout })
  },
  destroyExited: (t, p) => {
    const exitCode = num(p, 'exitCode')
    return exitCode === null
      ? null
      : t('ephemeralVm.errors.destroyExited', EN.destroyExited, { exitCode })
  },
  destroyExitedWithoutCode: (t) =>
    t('ephemeralVm.errors.destroyExitedWithoutCode', EN.destroyExitedWithoutCode),
  destroyFailed: (t) => t('ephemeralVm.errors.destroyFailed', EN.destroyFailed),
  destroyDisabled: (t) => t('ephemeralVm.errors.destroyDisabled', EN.destroyDisabled),
  cleanupStopped: (t) => t('ephemeralVm.errors.cleanupStopped', EN.cleanupStopped),
  cleanupInterrupted: (t) => t('ephemeralVm.errors.cleanupInterrupted', EN.cleanupInterrupted),
  sshTargetRemoveFailed: (t) =>
    t('ephemeralVm.errors.sshTargetRemoveFailed', EN.sshTargetRemoveFailed)
}

function isEphemeralVmFailureCode(code: string): code is EphemeralVmFailureCode {
  return Object.hasOwn(COPY, code)
}

/** Localized text for a coded failure; uncoded, unknown, or incomplete codes show the host's English. */
export function ephemeralVmErrorText(
  failure: EphemeralVmFailure,
  t: Translate = translate
): string {
  const code = failure.errorCode
  if (!code || !isEphemeralVmFailureCode(code)) {
    return failure.error
  }
  return COPY[code](t, failure.errorParams) ?? failure.error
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
