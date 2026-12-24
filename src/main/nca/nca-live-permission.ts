import type { AgentChatPermissionChoice } from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { RequestPermissionRequest } from '../acp/generated/acp-protocol.generated'
import {
  acpLatestPermissionPick,
  acpRunningPermission
} from '../acp/options/acp-live-permission-mode'
import type { AcpStructuredSession } from '../acp/session/acp-structured-session-contract'

// NCA snapshots the sandbox at prompt start, even when the session confirms a new mode.
const upgradedTurns = new WeakMap<AcpStructuredSession, string>()

export function noteNcaPermissionPick(
  session: AcpStructuredSession,
  next: AgentChatPermissionChoice
): void {
  if (session.spec.agent !== 'nca') {
    return
  }
  const turn = session.lane.openTurnId
  const running = acpRunningPermission(session)
  if (next !== 'full-access') {
    upgradedTurns.delete(session)
    // A prompt started with full privileges cannot be downgraded in place.
    if (running === 'full-access' && session.turns.running) {
      session.turns.interruptForPermissionTransition()
    }
  } else if (turn && session.turns.running && running === 'ask') {
    upgradedTurns.set(session, turn)
  }
}

/** Only a new one-shot command from this prompt can use the confirmed switch. */
export function ncaLiveCommandGrant(
  session: AcpStructuredSession,
  request: RequestPermissionRequest
): string | undefined {
  if (
    session.spec.agent !== 'nca' ||
    !session.turns.running ||
    !session.turns.acceptsRequests ||
    session.closeRequested ||
    session.ended ||
    !session.lane.openTurnId ||
    upgradedTurns.get(session) !== session.lane.openTurnId ||
    acpLatestPermissionPick(session) !== 'full-access' ||
    session.permission !== 'full-access' ||
    acpRunningPermission(session) !== 'full-access' ||
    request.toolCall.kind !== 'execute' ||
    request.toolCall.status !== 'pending'
  ) {
    return undefined
  }
  const raw = request.toolCall.rawInput
  if (
    !raw ||
    typeof raw !== 'object' ||
    !('action' in raw) ||
    raw.action !== 'shell.start.command' ||
    !('scope' in raw) ||
    raw.scope !== 'once' ||
    request.options.length !== 2 ||
    !request.options.some((option) => option.kind === 'reject_once')
  ) {
    return undefined
  }
  return request.options.find((option) => option.kind === 'allow_once')?.optionId
}
