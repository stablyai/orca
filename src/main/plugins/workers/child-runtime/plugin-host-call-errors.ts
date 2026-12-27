import {
  normalizePluginErrorCode,
  pluginError,
  type PluginError,
  type PluginErrorCode,
  type PluginResponse
} from '../../../../shared/plugins/frames/plugin-protocol'
import { errorMessage } from '../../../../shared/errors/error-message'

export type PluginHostCallError = Error & {
  code: PluginErrorCode
  retryable: boolean
  retryAfterMs?: number
}

export const CANCELLED_PLUGIN_ERROR = pluginError('cancelled', 'cancelled')

export function toWorkerErrorMessage(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error)
}

export function createHostCallError(error: PluginResponse['error']): PluginHostCallError {
  return Object.assign(new Error(error?.message ?? 'host call failed'), {
    code: normalizePluginErrorCode(error?.code),
    retryable: error?.retryable === true,
    ...(error?.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs })
  })
}

/** A handler's own `{ code }` (a known one) reaches the panel; anything else is `action_failed`. */
export function createPanelHandlerFailure(error: unknown): PluginError {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null
  return pluginError(normalizePluginErrorCode(code), errorMessage(error))
}
