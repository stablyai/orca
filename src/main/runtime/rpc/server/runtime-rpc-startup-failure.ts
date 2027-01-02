import type { RuntimeRpcStartErrorClass } from '../../../../shared/telemetry/schemas/telemetry-daemon-event-schemas'
import { track } from '../../../telemetry/client'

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

export function runtimeRpcStartFailureDetails(error: unknown): {
  message: string
  code: string | null
} {
  return {
    message: error instanceof Error ? error.message : typeof error === 'string' ? error : '',
    code: getErrorCode(error)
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
