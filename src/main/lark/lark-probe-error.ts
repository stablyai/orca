import type { LarkAccessProbeResult } from './lark-access-probe'
import { isLarkAuthError, isLarkPermissionPendingError, LarkApiError } from './lark-http-transport'

export function classifyProbeError(
  error: unknown,
  id: { botOpenId?: string; botName?: string }
): LarkAccessProbeResult | null {
  const errorCode = error instanceof LarkApiError ? error.code : null
  if (isLarkAuthError(error)) {
    return { status: 'auth_error', ...id, groupMsgStatus: 'unknown', errorCode }
  }
  return isLarkPermissionPendingError(error)
    ? { status: 'pending_admin', ...id, groupMsgStatus: 'pending_admin', errorCode }
    : null
}
