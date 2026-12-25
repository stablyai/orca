// @protected-copy: this copy fills the native "Orca CLI unavailable" message box.
import type { RuntimeRpcStartErrorClass } from '../../../../shared/telemetry/schemas/telemetry-daemon-event-schemas'
import { translateMain } from '../../../i18n/main-i18n'
import { track } from '../../../telemetry/client'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'

const MAX_VISIBLE_CAUSE_LENGTH = 500

const ERROR_CLASS_BY_CODE: Readonly<Record<string, RuntimeRpcStartErrorClass>> = {
  EACCES: 'permission_denied',
  EPERM: 'permission_denied',
  EADDRINUSE: 'address_in_use',
  EDQUOT: 'storage_unavailable',
  EIO: 'storage_unavailable',
  ENOSPC: 'storage_unavailable',
  EROFS: 'storage_unavailable',
  EINVAL: 'invalid_path',
  ENAMETOOLONG: 'invalid_path',
  ENOENT: 'invalid_path',
  ENOTDIR: 'invalid_path'
}

function getErrorCode(error: unknown, seen = new Set<object>()): string | null {
  if (typeof error !== 'object' || error === null || seen.has(error)) {
    return null
  }
  seen.add(error)
  // Unmapped wrapper codes must not hide nested EACCES/ENOSPC; stop only on recognized codes.
  const code = 'code' in error ? error.code : undefined
  if (typeof code === 'string') {
    const normalizedCode = code.toUpperCase()
    if (ERROR_CLASS_BY_CODE[normalizedCode]) {
      return normalizedCode
    }
  }
  return 'cause' in error ? getErrorCode(error.cause, seen) : null
}

export function classifyRuntimeRpcStartFailure(error: unknown): RuntimeRpcStartErrorClass {
  const code = getErrorCode(error)
  return (code && ERROR_CLASS_BY_CODE[code]) || 'unknown'
}

function describeRuntimeRpcStartFailure(error: unknown): string {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : translateMain(
            'runtimeRpc.startupFailure.unknownCause',
            'No additional error details were available.'
          )
  const normalized =
    raw.trim() ||
    translateMain(
      'runtimeRpc.startupFailure.unknownCause',
      'No additional error details were available.'
    )
  return normalized.length <= MAX_VISIBLE_CAUSE_LENGTH
    ? normalized
    : `${sliceAtCodeUnitLimit(normalized, MAX_VISIBLE_CAUSE_LENGTH - 1)}…`
}

// Restart fixes only address_in_use; permissions, full disks and missing directories need specific repair.
const GUIDANCE_BY_ERROR_CLASS: Readonly<
  Record<RuntimeRpcStartErrorClass, { key: string; fallback: string }>
> = {
  permission_denied: {
    key: 'runtimeRpc.startupFailure.guidance.permissionDenied',
    fallback:
      "Orca couldn't write its runtime file. Check permissions on Orca's data folder, then restart."
  },
  storage_unavailable: {
    key: 'runtimeRpc.startupFailure.guidance.storageUnavailable',
    fallback: 'Your disk may be full or read-only. Free up space, then restart Orca.'
  },
  invalid_path: {
    key: 'runtimeRpc.startupFailure.guidance.invalidPath',
    fallback:
      "Orca's data folder may be missing, moved, or at a path that is too long. Restore it or use a shorter path, then restart Orca."
  },
  address_in_use: {
    key: 'runtimeRpc.startupFailure.guidance.addressInUse',
    fallback: 'Another process may be holding the port. Restart Orca to try again.'
  },
  unknown: {
    key: 'runtimeRpc.startupFailure.guidance.unknown',
    fallback: 'Restart Orca to try again.'
  }
}

export type RuntimeRpcStartupFailureDialog = {
  type: 'error'
  buttons: string[]
  defaultId: number
  cancelId: number
  noLink: boolean
  title: string
  message: string
  detail: string
}

export function createRuntimeRpcStartupFailureDialogOptions(
  error: unknown
): RuntimeRpcStartupFailureDialog {
  const cause = describeRuntimeRpcStartFailure(error)
  const { key, fallback } = GUIDANCE_BY_ERROR_CLASS[classifyRuntimeRpcStartFailure(error)]
  return {
    type: 'error',
    buttons: [translateMain('runtimeRpc.startupFailure.continueButton', 'Continue without CLI')],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    title: translateMain('runtimeRpc.startupFailure.title', 'Orca CLI unavailable'),
    message: translateMain(
      'runtimeRpc.startupFailure.message',
      "Orca couldn't start its local command transport."
    ),
    detail: translateMain(
      'runtimeRpc.startupFailure.detail',
      'Orca will continue to work, but commands such as orca status, orca terminal, and orchestration are unavailable for this session.\n\n{{guidance}}\n\nCause: {{cause}}',
      { cause, guidance: translateMain(key, fallback) }
    )
  }
}

export function createPinnedPortUnavailableDialogOptions(
  port: number
): RuntimeRpcStartupFailureDialog {
  return {
    type: 'error',
    buttons: [translateMain('runtimeRpc.listenPortUnavailable.continueButton', 'Continue')],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    title: translateMain('runtimeRpc.listenPortUnavailable.title', 'Listening port unavailable'),
    message: translateMain(
      'runtimeRpc.listenPortUnavailable.message',
      "Orca couldn't listen on port {{port}}.",
      { port }
    ),
    detail: translateMain(
      'runtimeRpc.listenPortUnavailable.detail',
      "Another app may be using it, or this computer doesn't allow it. Devices can't connect directly to this computer for now.\n\nFree the port or change Listening port in Settings → Mobile, then restart Orca."
    )
  }
}

export function recordRuntimeRpcStartFailure(error: unknown): void {
  console.error('[runtime] Failed to start local RPC transport:', error)
  try {
    track('runtime_rpc_start_failed', {
      error_class: classifyRuntimeRpcStartFailure(error)
    })
  } catch (telemetryError) {
    console.error('[runtime] Failed to record RPC startup failure telemetry:', telemetryError)
  }
}
