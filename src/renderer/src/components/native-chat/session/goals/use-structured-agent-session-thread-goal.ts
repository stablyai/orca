import { runWithFinally } from '@/lib/run-with-finally'
import { toast } from 'sonner'
import type { AgentSessionGoalDisplay } from '../../../../../../shared/agent-session/thread-goals/agent-session-goal-check-display'
import { useCallback, useMemo } from 'react'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentOwnedThreadGoalCommand,
  agentSessionThreadGoalReport
} from '../../../../../../shared/agent-session/thread-goals/agent-session-thread-goal-report'
import type { AgentSessionOptionsResult } from '../../../../../../shared/agent-session/options/protocol/agent-session-options-result'
import type { AgentSessionThreadGoalChange } from '../../../../../../shared/agent-session/thread-goals/agent-session-thread-goal-wire'
import {
  agentSessionThreadGoalFailureOutcome,
  type AgentSessionThreadGoalOutcome
} from '../../../../../../shared/agent-session/failures/agent-session-write-failure'
import { getNativeChatAgentProfile } from '../../../../../../shared/native-chat/input/commands/native-chat-agent-profiles'
import type {
  CaptureStructuredAgentSessionPresentation,
  StructuredAgentSessionWrite
} from '../structured/writes/use-structured-agent-session-mutate'
import { rowsBesideStreamedText } from '../../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { useNativeChatViewGuard } from '../../pane/ownership/native-chat-view-memory'

const NO_PENDING: readonly AgentSessionThreadGoalChange[] = []

export type StructuredAgentSessionThreadGoal = {
  goal: AgentSessionGoalDisplay | null
  pending: boolean
  /** False for agent-owned /goal: clear uses a command and pause is unavailable. */
  hostChanges: boolean
  /** An agent-owned goal resumes through the agent's `/goal resume`. */
  agentResumes: boolean
  readOnly: boolean
  /** A change not accepted has its error shown separately. */
  change: (change: AgentSessionThreadGoalChange) => Promise<AgentSessionThreadGoalOutcome>
}

/** Null unless the host advertises goal changes or goal reports for this session. */
export function useStructuredAgentSessionThreadGoal(args: {
  journalItems: readonly AgentJournalRenderItem[]
  support: AgentSessionOptionsResult['threadGoal']
  reported: AgentSessionOptionsResult['reportedThreadGoal']
  journalEpoch?: string | null
  write: StructuredAgentSessionWrite
  capturePresentation: CaptureStructuredAgentSessionPresentation
  /** Sends the agent a command, for a goal only its own `/goal` changes. */
  send: (text: string) => boolean | 'queued'
  agent: string
}): StructuredAgentSessionThreadGoal | null {
  const { journalItems, write, capturePresentation, support, reported, journalEpoch, send } = args
  const profile = getNativeChatAgentProfile(args.agent)
  const agentResumes = profile?.resumesOwnGoal === true
  const readOnly = profile?.goalReadOnly === true
  // Kept with the chat tab: a view released mid-change returns still pending.
  const [pending, setPending, readPending] = useNativeChatViewGuard(
    'thread-goal-pending',
    NO_PENDING
  )
  const goalRows = rowsBesideStreamedText(journalItems)
  const report = useMemo(
    // Goal rows never carry reply text, so a streaming reply keeps the memo.
    () => agentSessionThreadGoalReport({ journalItems: goalRows, support, reported, journalEpoch }),
    [goalRows, support, reported, journalEpoch]
  )
  const hostChanges = support !== undefined
  const change = useCallback(
    async (next: AgentSessionThreadGoalChange): Promise<AgentSessionThreadGoalOutcome> => {
      if (!hostChanges) {
        const command = agentOwnedThreadGoalCommand(next, agentResumes)
        return command !== null && send(command) !== false ? 'accepted' : 'refused'
      }
      // Both goal entry and /goal keep the draft until the host accepts it.
      const current = readPending()
      if (
        next.kind === 'set' &&
        current.some((change) => change.kind === 'set' && change.objective === next.objective)
      ) {
        return 'refused'
      }
      const request = { ...next }
      setPending([...current, request])
      const isCurrent = capturePresentation()
      return await runWithFinally(
        async (): Promise<AgentSessionThreadGoalOutcome> => {
          const outcome = await write('agentSession.threadGoal', 'agentSession.threadGoal', {
            change: request
          })
          if (outcome.kind === 'done') {
            return 'accepted'
          }
          if (outcome.kind === 'dropped') {
            return 'refused'
          }
          if (isCurrent()) {
            toast.error(outcome.notice)
          }
          return agentSessionThreadGoalFailureOutcome(outcome.failure)
        },
        () => {
          setPending((changes) => {
            const remaining = changes.filter((change) => change !== request)
            return remaining.length === 0 ? NO_PENDING : remaining
          })
        }
      )
    },
    [agentResumes, capturePresentation, hostChanges, readPending, send, setPending, write]
  )
  if (report === null) {
    return null
  }
  return {
    goal: report.goal,
    pending: pending.length > 0,
    hostChanges,
    agentResumes,
    readOnly,
    change
  }
}
