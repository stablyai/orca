// Send force/replay close params only to advertising hosts.
import type { SessionTabCloseConsent } from '#shared/workspace-layout/client-views/session-tab-close'
import type {
  RuntimeStatus,
  RuntimeSessionTabCloseReason
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  SESSION_TAB_CLOSE_FORCE_RUNTIME_CAPABILITY,
  SESSION_TAB_CLOSE_PIN_CONSENT_RUNTIME_CAPABILITY,
  SESSION_TAB_CLOSE_REPLAY_REASON_RUNTIME_CAPABILITY
} from '#shared/remote-runtime/protocol/session-tabs-runtime-capabilities'

export function userTabCloseParams(
  status: RuntimeStatus | null,
  args: SessionTabCloseConsent & { reason?: RuntimeSessionTabCloseReason; replay?: true }
) {
  const supportsPinConsent = status?.capabilities?.includes(
    SESSION_TAB_CLOSE_PIN_CONSENT_RUNTIME_CAPABILITY
  )
  const supportsForce = status?.capabilities?.includes(SESSION_TAB_CLOSE_FORCE_RUNTIME_CAPABILITY)
  // Older hosts interpret force alone as consent to close a pinned tab.
  const force = args.force && supportsForce && (supportsPinConsent || args.pinConfirmed !== false)
  const reason =
    args.replay &&
    status?.capabilities?.includes(SESSION_TAB_CLOSE_REPLAY_REASON_RUNTIME_CAPABILITY)
      ? ('replay' as const)
      : args.reason
  return {
    reason,
    ...(force ? { force: true } : {}),
    ...(supportsPinConsent && args.pinConfirmed !== undefined
      ? { pinConfirmed: args.pinConfirmed }
      : {})
  }
}
