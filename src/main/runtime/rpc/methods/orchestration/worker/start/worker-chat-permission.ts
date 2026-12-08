import type { AgentChatPermissionChoice } from '../../../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  agentChatPermissionModes,
  savedChatPermissionMode
} from '../../../../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import { getStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../../orchestration/addressing/orchestration-caller-identity'
import type { OrcaSessionId } from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { turnActsForOwner } from '../../../../../../bots/bot-request-asker'
import { personSendsOf, typedInOrcaByOwner } from '../../../../../../bots/bot-typed-in-orca'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { readAcceptedBotTurn } from '../../messaging/bot-accepted-turn'

export type CoordinatorChatPermission = {
  /** The coordinator chat's agent; absent when Orca could not read one. */
  agent?: string
  mode: AgentChatPermissionChoice
  /** The coordinator's running turn acts for the owner, as Orca verified it. */
  ownerTurn?: true
}

const ASK: CoordinatorChatPermission = { mode: 'ask' }

/**
 * What a chat worker started on this host inherits from its coordinator chat. Enforced here: a
 * fresh structured start from a coordinator chat (an unreadable chat reads as Ask);
 * a paired Orca's start is decided by `receivingSidePermission` once its lineage is resolved. A
 * terminal coordinator keeps the new-chat default. Not enforced: a follow-up into a retained or
 * reopened worker chat keeps that chat's own saved mode, and a paired server too old to read this
 * applies its own default.
 */
export async function snapshotCoordinatorChatPermission(
  caller: OrchestrationEntryCaller | undefined,
  runtime: OrcaRuntimeService,
  start: { agent?: string }
): Promise<CoordinatorChatPermission | undefined> {
  const session = sessionCallerOf(caller)
  if (!session) {
    return undefined
  }
  const host = getStructuredAgentSessionHost()
  const { sessionId } = session
  const record = host?.deps.store.getRecord(sessionId)
  if (!host || !record) {
    return ASK
  }
  const support = agentChatPermissionModes(record.provider)
  if (!support) {
    const worker = start.agent
    if (record.provider !== 'pi' || (worker !== 'codex' && worker !== 'antigravity')) {
      return ASK
    }
    // Pi has no mode to inherit. Never widen to the global default.
    const optedIntoAuto = () =>
      runtime.requireStore().getSettings().agentPermissionOverrides?.[worker] === 'auto'
    return optedIntoAuto() &&
      (await acceptedInputActsForOwner(runtime, host, sessionId, true)) &&
      optedIntoAuto()
      ? { agent: record.provider, mode: 'auto' }
      : ASK
  }
  const saved = savedChatPermissionMode(support, record.permissionMode)
  const { adapter } = host.deps
  const launch = host.reads.childLaunchPermissionMode(sessionId)
  const requiresAcquisition = adapter.permissionModeRequiresAcquisition?.(sessionId, saved)
  if (saved === 'own') {
    const pending = requiresAcquisition ?? (launch !== undefined && launch !== 'own')
    const permission: CoordinatorChatPermission = {
      agent: record.provider,
      mode: pending ? 'ask' : saved
    }
    // Only another agent's worker reads the owner's turn: the same agent inherits the chat's own mode.
    return !pending &&
      start.agent !== record.provider &&
      (await acceptedInputActsForOwner(runtime, host, sessionId))
      ? { ...permission, ownerTurn: true }
      : permission
  }
  const running = adapter.runningPermissionMode?.(sessionId) ?? launch
  const pending = requiresAcquisition === true || (running !== undefined && running !== saved)
  return { agent: record.provider, mode: pending ? 'ask' : saved }
}

/** A paired Orca's start in the chat lineage this host resolved for it (its flag, or the retried or
 *  continued Dispatch's): no requester proof crosses the pairing, so Ask. Any other start keeps
 *  `snapshot`. */
export function receivingSidePermission(
  caller: OrchestrationEntryCaller | undefined,
  chatLineage: boolean,
  snapshot: CoordinatorChatPermission | undefined
): CoordinatorChatPermission | undefined {
  return caller?.kind === 'peer' && chatLineage ? ASK : snapshot
}

/** The running turn's exact accepted input (its opener and the steers its provider took, never a
 *  queued send) acts for the owner, and is unchanged across the decision. No running turn, a turn
 *  only a worker's report woke, any unreadable read, or any change reads as not the owner. */
async function acceptedInputActsForOwner(
  runtime: OrcaRuntimeService,
  host: NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>,
  sessionId: OrcaSessionId,
  directOnly = false
): Promise<boolean> {
  try {
    const work = await host.reads.currentWorkAtRest(sessionId)
    const active = work?.activeTurn()
    if (!work || !active) {
      return false
    }
    const reads = await host.journalReads(sessionId)
    const accepted = async (through: number) => {
      const read = await reads.turnAttribution(active.turnId, through)
      return read.turnItemId === active.item.itemId && read.cursor.epoch === work.cursor.epoch
        ? (read.messages ?? [])
        : []
    }
    const messages = await accepted(work.cursor.sequence)
    if (messages.length === 0) {
      return false
    }
    const sends = await Promise.all(messages.map((item) => reads.acceptedSendOfRow(item.itemId)))
    if (directOnly) {
      const personSends = personSendsOf(sends.filter((send) => send !== null))
      if (!messages.every((message) => typedInOrcaByOwner(message, personSends))) {
        return false
      }
    }
    const turn = readAcceptedBotTurn(runtime, runtime.getOrchestrationDb(), sessionId, {
      messages,
      submissions: sends.filter((send) => send !== null)
    })
    if (!turn || !turnActsForOwner(turn)) {
      return false
    }
    // The same turn still runs and has taken no input since it was read.
    const after = await host.reads.currentWorkAtRest(sessionId)
    if (after?.activeTurn()?.item.itemId !== active.item.itemId) {
      return false
    }
    // At the journal's head, not `after`'s cursor: a steer committed since that read still counts.
    const now = await accepted(Number.MAX_SAFE_INTEGER)
    return (
      now.length === messages.length &&
      now.every((item, index) => item.itemId === messages[index]?.itemId)
    )
  } catch {
    return false
  }
}
