// A linked chat the run that just ended cut mid-turn, and that this start did not continue, never
// ends that turn: its conversation would wait on it forever. Each such turn its conversation heard
// ends once, as interrupted, so the conversation offers Resume.

import type { JournalConnectorReplyRow } from '#shared/agent-session/journal/journal-connector-reply'
import type { SlackNotice } from './external-conversation-reply-recovery'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type {
  StructuredAgentSessionRestartCut,
  StructuredAgentSessionRestartResume
} from '../native-chat/agent-session-wire/recovery/structured-agent-session-restart-resume-contract'
import type { ConversationEvent } from './external-conversation-events'
import {
  findLinksForSession,
  type ExternalConversationLinkStore,
  type LinkedConversation
} from './external-conversation-links'
import type { ExternalConversationSeam } from './external-conversation-seam'
import { connectorReplyStampsOf } from '#shared/agent-session/journal/journal-connector-reply-turn'
import { turnOpenerOf } from './external-conversation-ended-turn'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { slackMirrorMayPost } from '#shared/connectors/slack-mirror-state'
import { opensConversationReport, stampedRequests } from './external-conversation-turn-opener'
import { replyEndState } from './external-conversation-turn-ends'
import { conversationPane } from './external-conversation-types'

type TurnEnded = Extract<ConversationEvent, { kind: 'turn-ended' }>

export type RestartCutTurnEndsDeps = {
  /** The launch continuation's chats the last run cut that this start did not continue. */
  cutByLastRun: ReadonlySet<string>
  startRetryResult?: (id: string) => Promise<boolean> | undefined
  onDismissed?: StructuredAgentSessionRestartResume['onDismissed']
  signal?: AbortSignal
  onDeferredEnd?: (end: TurnEnded) => void
  linksFor: (sessionId: string) => readonly LinkedConversation[]
  /** Opens the chat so its cut is read from its journal. */
  open: (sessionId: string) => Promise<unknown>
  offeredCuts: () => Promise<ReadonlyMap<string, StructuredAgentSessionRestartCut>>
  cutOf: (
    sessionId: string,
    offered: ReadonlyMap<string, StructuredAgentSessionRestartCut>
  ) => Promise<StructuredAgentSessionRestartCut | null>
  /** The message that opened the cut turn; undefined when it can't be read. */
  openerOf: (
    sessionId: string,
    turnId: string
  ) => Promise<AgentJournalRenderItem | null | undefined>
  /** When this process started: every turn the last run told is older, every turn of this run newer. */
  startedAt: number
  now: () => number
}

/** Whether the conversation was told of the turn this message opened: its own delivery, a
 *  continuation of its requests, mail finishing its ask (as ChatTurns hears them), or the owner's
 *  message the Slack mirror posted there. */
export function conversationHeardTurn(
  { link }: LinkedConversation,
  opener: AgentJournalRenderItem | null | undefined,
  options?: { requireActiveMirror?: boolean }
): boolean {
  const body = opener?.body
  if (!opener || body?.kind !== 'message') {
    return false
  }
  if (
    link.mirrorPosts?.[opener.itemId]?.state === 'posted' &&
    (!options?.requireActiveMirror || slackMirrorMayPost(link))
  ) {
    return true
  }
  const names = (conversation: { source: string; externalId: string } | undefined) =>
    conversation?.source === link.source && conversation.externalId === link.externalId
  return (
    names(body.connectorConversation) ||
    names(body.connectorDelivery?.conversation) ||
    Boolean(body.connectorClaim?.origin.some((stamp) => names(stamp.conversation))) ||
    // A plain linked chat answers one conversation, so any connector message is its delivery.
    (!link.bot && body.origin === 'connector') ||
    opensConversationReport(body, link)
  )
}

export async function restartCutTurnEnds(deps: RestartCutTurnEndsDeps): Promise<TurnEnded[]> {
  const linked = [...deps.cutByLastRun].flatMap((sessionId) =>
    deps.linksFor(sessionId).length > 0
      ? [{ id: sessionId, pending: deps.startRetryResult?.(sessionId) }]
      : []
  )
  const ends: TurnEnded[] = []
  const endOne = async (
    sessionId: string,
    emit: (event: TurnEnded) => void,
    readCut: () => Promise<StructuredAgentSessionRestartCut | null>
  ) => {
    await deps.open(sessionId)
    const cut = await readCut()
    // An agent that may still be running may still end its own turn; a lead that finished already
    // told its conversation how it went, though its background work was cut.
    if (!cut || cut.exitUnproven || cut.continuationUnconfirmed || cut.leadDone) {
      return
    }
    const opener = await deps.openerOf(sessionId, cut.turnId)
    for (const conversation of deps.linksFor(sessionId)) {
      if (!conversationHeardTurn(conversation, opener)) {
        continue
      }
      emit({
        kind: 'turn-ended',
        ...conversationPane(conversation.link, conversation.workspace.worktreeId),
        // A fence, not the turn's own start (lost with the last run): the cloud ends its open turn
        // when that turn is no newer, so this ends what the last run told, never one this start began.
        turnId: deps.startedAt,
        stopReason: 'interruption',
        // No words: Slack and GitHub edit the status only, Linear ends its session with the error.
        at: deps.now(),
        // Its own messages only: one sent since the restart is still waiting for its turn.
        ...(opener && conversation.link.source === 'telegram'
          ? {
              answers: stampedRequests(connectorReplyStampsOf(opener, [opener]), conversation.link)
            }
          : {})
      })
    }
  }
  // An earlier launch may have quit during its retry wait. Its cut now ends on dismissal.
  deps.onDismissed?.((rows) => {
    const tell = deps.onDeferredEnd
    for (const { sessionId: id, cut } of rows) {
      if (tell && !deps.signal?.aborted && !deps.cutByLastRun.has(id) && deps.linksFor(id).length) {
        void endOne(id, tell, async () => cut).catch((error) =>
          console.warn('[connector] ending dismissed turn failed', error)
        )
      }
    }
  })
  if (linked.length === 0) {
    return []
  }
  const offered = await deps.offeredCuts()
  for (const { id, pending } of linked) {
    const readCut = () => deps.cutOf(id, offered)
    const tell = deps.onDeferredEnd
    if (pending && tell) {
      void pending
        .then((continued) =>
          continued || deps.signal?.aborted ? undefined : endOne(id, tell, readCut)
        )
        .catch((error) => {
          console.warn('[connector] ending a deferred restart turn failed', error)
        })
    } else {
      await endOne(id, (event) => ends.push(event), readCut)
    }
  }
  return ends
}

/** Turn ends told now, or held until the next watch while none watches. */
export function heldTurnEnds(seam: () => Pick<ExternalConversationSeam, 'tellTurnEnd'> | null) {
  const held: TurnEnded[] = []
  const tell = (event: TurnEnded) => {
    if (!seam()?.tellTurnEnd(event)) {
      held.push(event)
    }
  }
  return { tell, flush: () => held.splice(0).forEach(tell) }
}

// A restart can lose the outward end while the durable cut is waiting for a switch.
export function restoreSlackPause(
  store: ExternalConversationLinkStore,
  tell: (end: TurnEnded) => void,
  signal?: AbortSignal
) {
  return async (
    id: string,
    turn: string,
    rows: JournalConnectorReplyRow[],
    notice: SlackNotice
  ) => {
    const owed = rows.filter(
      (r) =>
        r.conversation.source === 'slack' &&
        !r.claimMessageId &&
        r.cut?.turnId === turn &&
        r.cut.kind === 'usage_limit'
    )
    const host = getStructuredAgentSessionHost()
    if (!host || !owed.length) {
      return
    }
    const at = await notice(id, turn)
    if (signal?.aborted || host !== getStructuredAgentSessionHost() || at === 'superseded') {
      return
    }
    for (const { link, workspace } of findLinksForSession(store, id)) {
      const row = owed.find((r) => r.conversation.externalId === link.externalId)
      if (link.source === 'slack' && row) {
        const failure =
          typeof at === 'number' || !row.cutFailure
            ? { ...row.cutFailure, category: 'usage_limit' as const }
            : row.cutFailure
        tell({
          kind: 'turn-ended',
          ...conversationPane(link, workspace.worktreeId),
          turnId: Math.trunc(performance.timeOrigin),
          at: Date.now(),
          stateOnly: true,
          stopReason: 'failure',
          ...replyEndState(failure, true, at)
        })
      }
    }
  }
}

/** Once the launch continuation settled, the linked chats it left cut end their open turn; then
 *  so do kept chats whose agent ended before its reattach, cut after it. */
export function endRestartCutTurns(
  store: ExternalConversationLinkStore,
  launch: {
    continued: Promise<{
      cutByLastRun: ReadonlySet<string>
      goneCut?: Promise<ReadonlySet<string>>
    }>
  },
  signal: AbortSignal,
  tell: (event: TurnEnded) => void
): void {
  const end = async (cutByLastRun: ReadonlySet<string>, watch = false) => {
    const host = getStructuredAgentSessionHost()
    if (!host || signal.aborted) {
      return
    }
    const ends = await restartCutTurnEnds({
      cutByLastRun,
      signal,
      onDismissed: watch ? host.restartResume.onDismissed : undefined,
      onDeferredEnd: (event) => {
        if (!signal.aborted) {
          tell(event)
        }
      },
      linksFor: (sessionId) => findLinksForSession(store, sessionId),
      open: (sessionId) => host.reads.revealSession(sessionId).catch(() => null),
      offeredCuts: () => host.restartResume.offeredCuts(),
      cutOf: (sessionId, offered) => host.restartResume.cutOf(sessionId, offered),
      openerOf: (sessionId, turnId) => turnOpenerOf(host, sessionId, turnId),
      startedAt: Math.trunc(performance.timeOrigin),
      now: Date.now
    })
    if (!signal.aborted) {
      ends.forEach(tell)
    }
  }
  void launch.continued
    .then(async ({ cutByLastRun, goneCut }) => {
      const handled = new Set(cutByLastRun)
      await end(handled, true)
      const gone = await goneCut
      if (gone) {
        gone.forEach((id) => handled.add(id))
        await end(gone)
      }
    })
    .catch((error: unknown) => {
      console.warn('[connector] ending turns a restart cut failed', error)
    })
}
