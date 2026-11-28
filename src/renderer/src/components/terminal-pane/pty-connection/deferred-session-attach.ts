import type { ConnectPanePtySession } from './connect-pane-pty-session'
import { runDeferredSessionReattachChoice } from './reattach/deferred-session-reattach-choice'
import { connectUnservedSshPaneTarget } from './host-ownership/unserved-ssh-pane-connect'
import { startDeferredSessionReattach } from './reattach/deferred-session-reattach-connect'
import { attachMainStartedPane, attachesMainStartedPane } from './attach/main-pane-attach'

export function runDeferredSessionAttach(session: ConnectPanePtySession): void {
  // COMPAT(legacy-relay-bridge, revisit 2027-01-15): reattach the relay-era terminal it still runs.
  if (session.legacyRelayBridgePtyId && !session.pendingReplacedPtyId) {
    startDeferredSessionReattach(session, session.legacyRelayBridgePtyId)
    return
  }
  // A window tab main starts: its one connect attaches, and never reaches the start choice.
  if (attachesMainStartedPane(session)) {
    attachMainStartedPane(session)
    return
  }
  if (session.unservedSshTargetId) {
    connectUnservedSshPaneTarget(session, session.unservedSshTargetId)
    return
  }
  runDeferredSessionReattachChoice(session)
}
