import { memo, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { HostInstance } from 'react-native'
import {
  botGroupOperationAdmitted,
  botGroupWokenOperation,
  createBotGroupJournalIndexer,
  type BotGroupSessionTurnReader
} from '#shared/bots/groups/bot-group'
import { botGroupTakesOverOf } from '#shared/bots/groups/bot-group-turn-takeovers'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { latestStructuredAgentSessionRequest } from '#shared/agent-session/requests/structured-agent-session-latest-request'
import { agentSessionComposerStartFailureFacts } from '#shared/agent-session/failures/agent-session-composer-start-failure'
import { rowsBesideStreamedText } from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'
import type { AgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { createKeyedUpdateListeners } from '../host-screen/identity/updates/keyed-update-listeners'
import { useAppActive } from '../hooks/use-now'
import type { StructuredMobileSession } from '../session/native-chat/agent-session/mobile-structured-agent-session-contract'
import type { StructuredAgentSessionHostSupport } from '../session/native-chat/agent-session/mobile-structured-agent-session-host-support'
import { useMobileChatAttentionRead } from '../session/native-chat/status/use-mobile-chat-attention-read'
import { useMobileStructuredAgentSession } from '../session/native-chat/agent-session/use-mobile-structured-agent-session'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { MobileBotGroupReaderTurn } from './use-mobile-bot-group-transcript'

const HISTORY_RETRY_INITIAL_MS = 500
const HISTORY_RETRY_MAX_MS = 4_000

export type MobileBotGroupSession = StructuredMobileSession & {
  groupTurnItems: BotGroupSessionTurnReader
  /** The failed start the room's composer says, as the member's own chat would. */
  startFailure: NativeChatMessage | null
  startFailureFacts: readonly AgentSessionFailureFact[]
}

function createRoomSessions() {
  const current = new Map<string, MobileBotGroupSession>()
  // Only loading, working state, pending prompts and failed starts affect the room outside the turns.
  let header = {
    loaded: new Set<string>(),
    working: new Set<string>(),
    prompts: new Map<string, MobileBotGroupSession>(),
    startFailures: new Map<string, NativeChatMessage>()
  }
  const listeners = createKeyedUpdateListeners()
  const read = (id: string) => current.get(id)
  const snapshot = () => header
  const report = (id: string, session: MobileBotGroupSession | null) => {
    if (current.get(id) === (session ?? undefined)) {
      return
    }
    if (session) {
      current.set(id, session)
    } else {
      current.delete(id)
    }
    const busy = !!session?.isWorking
    const pending = session?.permission || session?.question ? session : undefined
    const ready = session?.session.transcriptLoading === false
    const failed = session?.startFailure ?? undefined
    const headerChanged =
      ready !== header.loaded.has(id) ||
      busy !== header.working.has(id) ||
      pending !== header.prompts.get(id) ||
      failed !== header.startFailures.get(id)
    if (headerChanged) {
      const loaded = new Set(header.loaded)
      const working = new Set(header.working)
      const prompts = new Map(header.prompts)
      const startFailures = new Map(header.startFailures)
      if (ready) {
        loaded.add(id)
      } else {
        loaded.delete(id)
      }
      if (busy) {
        working.add(id)
      } else {
        working.delete(id)
      }
      if (pending) {
        prompts.set(id, pending)
      } else {
        prompts.delete(id)
      }
      if (failed) {
        startFailures.set(id, failed)
      } else {
        startFailures.delete(id)
      }
      header = { loaded, working, prompts, startFailures }
    }
    listeners.notify([id], !headerChanged)
  }
  return {
    read,
    snapshot,
    report,
    subscribe: listeners.subscribe,
    subscribeKey: listeners.subscribeKey
  }
}

export type RoomSessionUpdates = Pick<
  ReturnType<typeof createRoomSessions>,
  'read' | 'subscribeKey'
>

export function useMobileBotGroupSessions() {
  const [updates] = useState(createRoomSessions)
  const { loaded, working, prompts, startFailures } = useSyncExternalStore(
    updates.subscribe,
    updates.snapshot,
    updates.snapshot
  )
  return { loaded, working, prompts, startFailures, report: updates.report, updates }
}

export const MobileBotGroupReader = memo(function Reader({
  turn,
  client,
  pairedHostClient = client,
  sourceIdentity,
  support,
  report,
  onError,
  visible,
  shownPromptId,
  endMark,
  connected
}: {
  turn: MobileBotGroupReaderTurn
  client: RpcClient
  pairedHostClient?: RpcClient
  sourceIdentity?: string
  support: StructuredAgentSessionHostSupport
  visible: boolean
  /** The member whose request the room shows; the others' are only counted. */
  shownPromptId: string | null
  /** Sits after the room's newest row. */
  endMark: HostInstance | null
  connected: boolean
  report: (id: string, session: MobileBotGroupSession | null) => void
  onError: (message: string) => void
}) {
  const session = useMobileStructuredAgentSession({
    client,
    pairedHostClient,
    sourceIdentity,
    sessionId: turn.sessionId,
    agent: turn.agent,
    enabled: visible,
    connected,
    hostSupport: support,
    onSendError: onError
  })
  const indexJournal = useMemo(() => createBotGroupJournalIndexer(), [])
  const takesOver = useMemo(() => botGroupTakesOverOf(turn.personOperationIds), [turn])
  const groupTurnItems = useMemo(
    () => indexJournal(session.journal, turn.operationIds, undefined, takesOver),
    [indexJournal, session.journal.items, session.journal.submissions, turn.operationIds, takesOver]
  )
  const promptShown = (!session.permission && !session.question) || shownPromptId === turn.sessionId
  // The session can answer a post before the room lists it; an answer the room never draws stays unread.
  const { items, submissions } = session.journal
  const latestDrawn = useMemo(() => {
    const latest = latestStructuredAgentSessionRequest(items, submissions)
    // A long turn's own record can be older than the loaded rows.
    const row = items.findLast((item) =>
      latest
        ? item.itemId === latest.id || readAgentJournalTurn(item.body)?.turnId === latest.id
        : item.turnScope?.kind === 'turn'
    )
    return (
      row !== undefined &&
      turn.operationIds.some((id) => {
        const { items: drawn, openerKeepsTurn } = groupTurnItems.readTurn(id)
        // Once the turn ends, only its opener's post draws the answer.
        if (openerKeepsTurn && latest?.turnState !== 'running') {
          return false
        }
        return (
          id === botGroupWokenOperation(turn.sessionId, row.itemId) ||
          groupTurnItems.readOperation(id).prompt === row ||
          drawn.includes(row)
        )
      })
    )
  }, [groupTurnItems, items, submissions, turn])
  useMobileChatAttentionRead(
    visible && promptShown && latestDrawn ? session.attentionRead : null,
    endMark
  )
  const { hasMore, loadEarlier, status } = session.session
  const active = useAppActive()
  // Queued or refused turns have no older rows to find.
  const missing =
    active &&
    visible &&
    connected &&
    status === 'ready' &&
    hasMore &&
    turn.operationIds.some(
      (id) => botGroupOperationAdmitted(session.journal, id) && !groupTurnItems.hasTurnRows(id)
    )
  const before = missing ? session.journal.items[0]?.sequence : undefined
  useEffect(() => {
    if (before === undefined) {
      return
    }
    // New cursors page immediately. Back off on a stalled cursor, even while replies stream.
    let delay = HISTORY_RETRY_INITIAL_MS
    let retry: ReturnType<typeof setTimeout>
    const read = () => {
      void loadEarlier()
      retry = setTimeout(read, delay)
      delay = Math.min(delay * 2, HISTORY_RETRY_MAX_MS)
    }
    read()
    return () => clearTimeout(retry)
  }, [before, loadEarlier])
  const { startFailureId } = session
  const startFailure = useMemo(
    () =>
      startFailureId === null
        ? null
        : (session.session.messages.findLast((message) => message.id === startFailureId) ?? null),
    [session.session.messages, startFailureId]
  )
  const structure = rowsBesideStreamedText(items)
  const startFailureFacts = useMemo(
    () => agentSessionComposerStartFailureFacts(structure),
    [structure]
  )
  const view = useMemo(
    () => ({ ...session, groupTurnItems, startFailure, startFailureFacts }),
    [session, groupTurnItems, startFailure, startFailureFacts]
  )
  useEffect(() => {
    report(turn.sessionId, view)
  }, [turn.sessionId, view, report])
  useEffect(() => () => report(turn.sessionId, null), [turn.sessionId, report])
  return null
})
