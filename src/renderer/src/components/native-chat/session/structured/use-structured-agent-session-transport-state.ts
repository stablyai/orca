import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { formatContextTokenCount } from '#shared/native-chat/native-chat-context-usage-summary'
import {
  runningStructuredAgentSessionTurnId,
  structuredAgentSessionHostSaysWorking,
  isStructuredAgentSessionThinking
} from '#shared/agent-session/view/structured-agent-session-live-turn'
import { structuredAgentSessionQueueSendsNext } from '#shared/agent-session/view/structured-agent-session-queue-sends-next'
import { isStructuredAgentSessionMainAgentWorking } from '#shared/agent-session/view/structured-agent-session-main-agent-working'
import type { StructuredAgentSessionState } from '#shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { StructuredAgentSubagentRoster } from '#shared/agent-session/view/structured-agent-session-subagent-roster'
import { codexActivityStands } from '#shared/native-chat/tools/native-chat-live-step'
import { selectStructuredAgentTurnActivity } from '#shared/native-chat/transcript/turns/native-chat-turn-activity'
import {
  offersQueuedCommandStop,
  structuredSessionBackgroundTasksView
} from '#shared/agent-session/view/structured-session-background-tasks-view'
import { structuredSessionForegroundCommands } from '#shared/agent-session/view/structured-session-foreground-commands'
import { useStructuredAgentTurnTiming } from '../../conversation/turns/use-structured-agent-turn-timing'
import { agentSessionCurrentContextRows } from '#shared/agent-session/conversation-context/agent-session-context-clear'
import { rowsBesideStreamedText } from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { awaitingCurrentRequestsAuthority } from '#shared/agent-session/requests/agent-session-current-requests'

const NO_JOURNAL_ITEMS: StructuredAgentSessionState['items'] = []
const NO_SUBMISSIONS: StructuredAgentSessionState['submissions'] = []
const NO_SUBAGENT_ROSTER: StructuredAgentSubagentRoster = new Map()

/** Host prompt/working evidence; older hosts omit it and readers derive state from journal rows. */
export type StructuredAgentSessionHostWork = {
  actionablePromptIds?: readonly string[]
  working?: boolean
  /** Client minus host clock, for starts the host stamped in the running turn. */
  hostClockOffsetMs?: number
  stopTaken?: boolean
}

export function useStructuredAgentSessionTransportState(
  state: StructuredAgentSessionState,
  enabled: boolean,
  agent: string
) {
  const journalItems = enabled ? state.items : NO_JOURNAL_ITEMS
  const submissions = enabled ? state.submissions : NO_SUBMISSIONS
  const subagentRoster = (enabled ? state.subagentRoster : undefined) ?? NO_SUBAGENT_ROSTER
  const fence = enabled ? state.fence : null
  const latestTurn = enabled ? state.latestTurn : undefined
  const actionablePromptIds = enabled ? state.actionablePromptIds : undefined
  // These projections never read reply text, so a streaming reply keeps their memos.
  const rows = rowsBesideStreamedText(journalItems)
  const current = useMemo(
    () => agentSessionCurrentContextRows(rows, submissions),
    [rows, submissions]
  )
  // A long turn’s record may be off-page; prefer the host’s whole-journal answer.
  const turnId = runningStructuredAgentSessionTurnId({ items: rows, latestTurn })
  // Prefer current-provider host evidence; older hosts use the same projection as session lists so chat and sidebar agree.
  const hostWorking = enabled ? state.working : undefined
  const isWorking = structuredAgentSessionHostSaysWorking(hostWorking, () =>
    isStructuredAgentSessionMainAgentWorking(turnId, current.submissions, fence)
  )
  const retryHostClock =
    enabled && state.activity?.retry?.retryAt !== undefined ? state.hostClock : null
  const activity = enabled ? state.activity : null
  const t = useTranslate()
  const turnActivity = useMemo(() => {
    if (activity?.estimatedThinkingTokens !== undefined && activity.turnId === turnId) {
      const count = activity.estimatedThinkingTokens
      return {
        kind: 'description' as const,
        text: t('components.native-chat.status.thinkingTokens', 'Thinking… (~{{tokens}} tokens)', {
          count,
          tokens: formatContextTokenCount(count),
          defaultValue_one: 'Thinking… (~{{tokens}} token)'
        })
      }
    }
    const thinking = () => isStructuredAgentSessionThinking({ items: rows, latestTurn })
    const stands = agent !== 'codex' || !activity || codexActivityStands(activity, thinking)
    return selectStructuredAgentTurnActivity(rows, turnId, stands ? activity : null, retryHostClock)
  }, [activity, agent, latestTurn, retryHostClock, rows, t, turnId])
  const turnTiming = useStructuredAgentTurnTiming(
    {
      items: journalItems,
      submissions,
      latestTurn,
      ...(enabled ? { hostClock: state.hostClock } : {})
    },
    turnId
  )
  const backgroundTasks = useMemo(() => {
    const roster = enabled ? state.backgroundTasks : null
    return structuredSessionBackgroundTasksView(
      roster,
      turnId,
      structuredSessionForegroundCommands(roster, { items: rows, latestTurn })
    )
  }, [enabled, rows, latestTurn, state.backgroundTasks, turnId])
  const nextQueuedMessageId = enabled ? state.nextQueuedMessageId : null
  const { isMonitoring } = backgroundTasks
  const queueSendsNext = useMemo(
    () =>
      structuredAgentSessionQueueSendsNext(
        { nextQueuedMessageId, queuedMessages: state.queuedMessages },
        { agent, isWorking, isMonitoring }
      ),
    [agent, isMonitoring, isWorking, nextQueuedMessageId, state.queuedMessages]
  )
  const { hostClockOffsetMs, stopTaken } = turnTiming
  const hostWork = useMemo<StructuredAgentSessionHostWork>(
    () => ({
      ...(actionablePromptIds ? { actionablePromptIds } : {}),
      ...(hostWorking !== undefined ? { working: hostWorking } : {}),
      ...(hostClockOffsetMs !== undefined ? { hostClockOffsetMs } : {}),
      stopTaken
    }),
    [actionablePromptIds, hostWorking, hostClockOffsetMs, stopTaken]
  )
  return {
    journalItems,
    currentRequests: enabled ? state.currentRequests : undefined,
    awaitingPromptAuthority: enabled && awaitingCurrentRequestsAuthority(state),
    latestTurn,
    actionablePromptIds,
    hostWork,
    subagentRoster,
    submissions,
    fence,
    turnId,
    isWorking,
    turnActivity,
    // A queued message is the next prompt already; a guess beside it would mislead.
    promptSuggestion:
      enabled && !state.queuedMessages?.length ? (state.promptSuggestion ?? null) : null,
    liveContextUsage: enabled ? (state.liveContextUsage ?? null) : null,
    turnTiming,
    // null = no drafts or no claim; the projection treats both as an empty list.
    queuedMessages: (enabled ? state.queuedMessages : null) ?? null,
    queuePause: (enabled ? state.queuePause : null) ?? null,
    /** Working only because the queue is about to send: nothing is in flight to stop yet. */
    queueSendsNext,
    /** A new send waits: the agent works, or the host holds a queued one ahead of it. */
    sendsWait: isWorking || nextQueuedMessageId != null,
    backgroundTasks,
    /** Set while only commands this idle Codex chat can stop together are running. */
    commandStopFence:
      enabled &&
      agent === 'codex' &&
      isMonitoring &&
      !isWorking &&
      !state.queuePause &&
      !awaitingCurrentRequestsAuthority(state) &&
      offersQueuedCommandStop(state.backgroundTasks)
        ? fence
        : null,
    conversationBusy: Boolean(turnId || isMonitoring)
  }
}
