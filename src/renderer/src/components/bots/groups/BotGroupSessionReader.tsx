import { memo, startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useStructuredAgentSession } from '../../native-chat/session/structured/use-structured-agent-session'
import { createStreamedRowsReader } from '../../native-chat/session/structured/read/streamed-reply-hold'
import { useNativeChatAsyncQuestions } from '../../native-chat/prompts/use-native-chat-async-questions'
import { useStructuredAgentSessionAsyncQuestionSkip } from '../../native-chat/prompts/use-structured-agent-session-async-question-skip'
import {
  NativeChatAsyncQuestionAnnouncement,
  structuredAsyncQuestionSource
} from '../../native-chat/prompts/NativeChatStructuredAsyncQuestion'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { QueuedMessageCard } from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import type { AskPrompt } from '../../../../../shared/native-chat/input/questions/native-chat-ask-types'
import {
  structuredAgentSessionHostExecutionArgs,
  useStructuredAgentSessionHostExecution
} from '@/components/native-chat/session/status/structured-agent-session-status-hooks'
import {
  createBotGroupJournalIndexer,
  type BotGroupSessionTurnReader,
  type BotGroupTurn
} from '../../../../../shared/bots/groups/bot-group'
import { rowsBesideStreamedText } from '../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { structuredAgentTurnAnchors } from '../../../../../shared/native-chat/transcript/turns/native-chat-turn-membership'
import { agentSessionComposerStartFailureFacts } from '#shared/agent-session/failures/agent-session-composer-start-failure'
import type { AgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostStructuredAgentsVersion } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useNativeChatStartFailureNotice } from '../../native-chat/messages/notices/use-native-chat-start-failure-notice'
import type { NativeChatComposerNotice } from '../../native-chat/composer/controls/native-chat-composer-notice'
import { useStructuredAgentSessionHostLabel } from '../../native-chat/pane/ownership/use-structured-agent-session-host-label'
import { useBotGroupSessionHistoryPaging } from './use-bot-group-session-history-paging'
import {
  useNativeChatFork,
  type NativeChatForkSurface
} from '@/components/native-chat/messages/actions/use-native-chat-fork'
import { botGroupSideChatLaunch } from './bot-group-side-chat-launch'

/** The question a member asked without stopping, as its own chat would show it. */
export type BotGroupMemberAsyncQuestion = {
  prompt: AskPrompt
  dismiss: () => void
  ownerKey: string
  answerPending: boolean
}

export type BotGroupSession = ReturnType<typeof useStructuredAgentSession> & {
  agent: string
  groupTurnItems: BotGroupSessionTurnReader
  /** `groupTurnItems` with the reply's newest words, which the rest of the room sits out. */
  readLiveTurns: () => BotGroupSessionTurnReader
  asyncQuestion: BotGroupMemberAsyncQuestion | null
  /** What still queues a posted answer: the member's queue cards and the steers its host holds. */
  answerCards: readonly Pick<QueuedMessageCard, 'messageId' | 'hold'>[]
  /** The failed start the room's composer says, as the member's own chat would. */
  startFailure: NativeChatComposerNotice | null
  startFailureFacts: readonly AgentSessionFailureFact[]
  /** A side chat forked from this member's conversation, beside the room. */
  sideChat?: NativeChatForkSurface
}

export function useBotGroupSessions(): {
  sessions: ReadonlyMap<string, BotGroupSession>
  /** Kept while other members stream, so the composer does not draw again for each word. */
  startFailures: ReadonlyMap<string, NativeChatComposerNotice>
  report: (sessionId: string, session: BotGroupSession | null) => void
} {
  const [{ sessions, startFailures }, setSessions] = useState<{
    sessions: ReadonlyMap<string, BotGroupSession>
    startFailures: ReadonlyMap<string, NativeChatComposerNotice>
  }>(() => ({ sessions: new Map(), startFailures: new Map() }))
  const mountedRef = useRef(true)
  const [pending] = useState(() => new Map<string, BotGroupSession | null>())
  const flushScheduledRef = useRef(false)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      pending.clear()
    }
  }, [pending])
  const report = useCallback(
    (sessionId: string, session: BotGroupSession | null) => {
      pending.set(sessionId, session)
      if (flushScheduledRef.current) {
        return
      }
      flushScheduledRef.current = true
      // Coalesce reader fan-in outside passive effects and off DefaultLane so staggered SyncLane updates across many bots cannot trip React #185.
      queueMicrotask(() => {
        flushScheduledRef.current = false
        if (!mountedRef.current || pending.size === 0) {
          return
        }
        const batch = [...pending.entries()]
        pending.clear()
        startTransition(() =>
          setSessions((current) => {
            let next: Map<string, BotGroupSession> | null = null
            for (const [id, value] of batch) {
              if (value ? current.sessions.get(id) === value : !current.sessions.has(id)) {
                continue
              }
              if (next === null) {
                next = new Map(current.sessions)
              }
              if (value) {
                next.set(id, value)
              } else {
                next.delete(id)
              }
            }
            return next ? { sessions: next, startFailures: failuresOf(next, current) } : current
          })
        )
      })
    },
    [pending]
  )
  return { sessions, startFailures, report }
}

function failuresOf(
  sessions: ReadonlyMap<string, BotGroupSession>,
  { startFailures: last }: { startFailures: ReadonlyMap<string, NativeChatComposerNotice> }
): ReadonlyMap<string, NativeChatComposerNotice> {
  const next = new Map(
    [...sessions].flatMap(([id, { startFailure }]) => (startFailure ? [[id, startFailure]] : []))
  )
  return next.size === last.size && [...next].every(([id, notice]) => last.get(id) === notice)
    ? last
    : next
}

export const BotGroupSessionReader = memo(function BotGroupSessionReader({
  target,
  turn,
  botWorkspaceId,
  roomWorkspaceId,
  tabId,
  chosen = false,
  visible,
  report
}: {
  /** The group's host, which runs its members' sessions. */
  target: RuntimeClientTarget
  turn: Pick<BotGroupTurn, 'sessionId' | 'agent'> & {
    operationIds: readonly string[]
    /** The room's person posts, whose steer into a turn a person's post opened takes its reply. */
    personOperationIds?: ReadonlySet<string>
  }
  /** The member bot's workspace, where its side chats live. */
  botWorkspaceId?: string
  /** The room's workspace and tab, where its side chats open beside it. */
  roomWorkspaceId?: string
  tabId: string
  chosen?: boolean
  visible: boolean
  report: (sessionId: string, session: BotGroupSession | null) => void
}): React.JSX.Element {
  const hostExecution = useStructuredAgentSessionHostExecution(turn.sessionId, target)
  const activeAgent = hostExecution.agent ?? turn.agent
  const controller = useStructuredAgentSession({
    sessionId: turn.sessionId,
    agent: activeAgent,
    target,
    isVisible: visible,
    readRailOutline: false,
    // A member with a room turn offers side chat, so its session needs the fork support read.
    readComposerOptions: chosen || (botWorkspaceId !== undefined && turn.operationIds.length > 0),
    queueFollowUps: true,
    holdsStreamedReply: true,
    ...structuredAgentSessionHostExecutionArgs(hostExecution)
  })
  const structure = rowsBesideStreamedText(controller.journalItems)
  const turnAnchors = useMemo(
    () => structuredAgentTurnAnchors(structure, controller.submissions),
    [structure, controller.submissions]
  )
  const indexJournal = useMemo(() => createBotGroupJournalIndexer(), [])
  const persons = turn.personOperationIds
  const takesOver = useMemo(
    () => (persons ? (operationId: string) => persons.has(operationId) : undefined),
    [persons]
  )
  const { journalItems, streamedReply, submissions } = controller
  const indexRows = useCallback(
    (items: typeof journalItems) =>
      indexJournal({ items, submissions }, turn.operationIds, turnAnchors, takesOver),
    [indexJournal, submissions, turn.operationIds, turnAnchors, takesOver]
  )
  const journal = useMemo(() => indexRows(journalItems), [indexRows, journalItems])
  const readLiveTurns = useMemo(
    () => (streamedReply ? createStreamedRowsReader(streamedReply, indexRows) : () => journal),
    [streamedReply, indexRows, journal]
  )
  useBotGroupSessionHistoryPaging({
    target,
    sessionId: turn.sessionId,
    operationIds: turn.operationIds,
    visible,
    epoch: controller.epoch,
    readCurrent: controller.readCurrent,
    hasOlder: controller.hasOlder,
    loadingOlder: controller.loadingOlder,
    olderHistoryGeneration: controller.olderHistoryGeneration,
    journal,
    oldestSequence: controller.journalItems[0]?.sequence ?? null,
    holdsQueuedMessage: controller.queuedMessages.holds,
    loadOlder: controller.loadOlder,
    retainHistory: controller.retainHistory,
    trimHistory: controller.trimHistory
  })
  const { asyncQuestion, answerCards, announcement } = useMemberAsyncQuestion(
    target,
    turn.sessionId,
    activeAgent,
    controller
  )
  const agentsVersion = useHostStructuredAgentsVersion()
  const executionHostId = getRuntimeTargetHostId(target)
  const startFailure = useNativeChatStartFailureNotice({
    live: { items: controller.liveJournalItems, submissions: controller.liveSubmissions },
    phase: hostExecution.phase,
    agentName: recomputeOn([agentsVersion], () =>
      structuredAgentLabel(activeAgent, executionHostId)
    ),
    host: {
      hostLabel: useStructuredAgentSessionHostLabel(target),
      remoteHost: target.kind === 'environment'
    }
  })
  const startFailureFacts = useMemo(
    () => agentSessionComposerStartFailureFacts(structure),
    [structure]
  )
  const sideChatLaunch = useMemo(
    () => botGroupSideChatLaunch(target.kind, botWorkspaceId, roomWorkspaceId, tabId),
    [botWorkspaceId, roomWorkspaceId, tabId, target.kind]
  )
  const sideChat = useNativeChatFork({
    sessionId: turn.sessionId,
    tabId,
    agent: activeAgent,
    target,
    worktreeId: sideChatLaunch?.worktreeId ?? null,
    surface: sideChatLaunch?.surface,
    pendingKey: `bot-group-side-chat:${turn.sessionId}`,
    items: controller.journalItems,
    submissions: controller.submissions,
    latestTurn: controller.latestTurn,
    epoch: controller.epoch,
    contextFloor: controller.contextFloor,
    sessionForkSupport: controller.forkSupport
  })
  const session = useMemo(
    () => ({
      ...controller,
      agent: activeAgent,
      groupTurnItems: journal,
      readLiveTurns,
      asyncQuestion,
      answerCards,
      startFailure,
      startFailureFacts,
      sideChat
    }),
    [
      controller,
      activeAgent,
      journal,
      readLiveTurns,
      asyncQuestion,
      answerCards,
      startFailure,
      startFailureFacts,
      sideChat
    ]
  )
  useEffect(() => {
    report(turn.sessionId, session)
  }, [turn.sessionId, report, session])
  useEffect(() => () => report(turn.sessionId, null), [turn.sessionId, report])
  return <NativeChatAsyncQuestionAnnouncement announcement={announcement} />
})

/** Reads a member's async question with the inputs its own chat pane uses. */
function useMemberAsyncQuestion(
  target: RuntimeClientTarget,
  sessionId: string,
  agent: string,
  controller: Pick<
    ReturnType<typeof useStructuredAgentSession>,
    'epoch' | 'messages' | 'prompts' | 'queuedMessages' | 'status'
  >
): Pick<BotGroupSession, 'asyncQuestion' | 'answerCards'> &
  Pick<ReturnType<typeof useNativeChatAsyncQuestions>, 'announcement'> {
  const skip = useStructuredAgentSessionAsyncQuestionSkip(target, sessionId)
  const { epoch } = controller
  const paneKey = chatPaneKey(sessionId)
  const { sourceKey, sourceScope } = useMemo(
    () => structuredAsyncQuestionSource(target, agent, sessionId, epoch),
    [target, agent, sessionId, epoch]
  )
  const queuedCards = controller.queuedMessages.cards
  const queuedTexts = useMemo(() => queuedCards.map((card) => card.text), [queuedCards])
  const { prompt, announcement, dismiss, ownerKey, answerPending, heldSteers } =
    useNativeChatAsyncQuestions({
      paneKey,
      sourceKey,
      sourceScope,
      viewKey: paneKey,
      messages: controller.messages,
      settled: controller.status === 'ready' && controller.prompts.length === 0,
      queuedTexts,
      skip
    })
  const asyncQuestion = useMemo(
    () => (prompt ? { prompt, dismiss, ownerKey, answerPending } : null),
    [prompt, dismiss, ownerKey, answerPending]
  )
  const answerCards = useMemo(
    () => (heldSteers.length > 0 ? [...queuedCards, ...heldSteers] : queuedCards),
    [queuedCards, heldSteers]
  )
  return { asyncQuestion, answerCards, announcement }
}
