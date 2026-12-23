import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  agentOwnedThreadGoalCommand,
  agentSessionThreadGoalReport
} from '../../../../../../src/shared/agent-session/thread-goals/agent-session-thread-goal-report'
import { getNativeChatAgentProfile } from '../../../../../../src/shared/native-chat/input/commands/native-chat-agent-profiles'
import type {
  AgentSessionThreadGoalChange,
  AgentSessionThreadGoalResult
} from '../../../../../../src/shared/agent-session/thread-goals/agent-session-thread-goal-wire'
import { agentSessionWriteNoticeParts } from '../../../../../../src/shared/agent-session/failures/agent-session-refusal-notice'
import {
  agentSessionThreadGoalFailureOutcome,
  type AgentSessionThreadGoalOutcome
} from '../../../../../../src/shared/agent-session/failures/agent-session-write-failure'
import type { AgentSessionGoalDisplay } from '../../../../../../src/shared/agent-session/thread-goals/agent-session-goal-check-display'
import type { AgentSessionOptionsResult } from '../../../../../../src/shared/agent-session/options/protocol/agent-session-options-result'
import type { StructuredAgentSessionState } from '../../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { StructuredAgentSessionComposerOptions } from '../../../../../../src/shared/agent-session/view/structured-agent-session-composer'
import { mobileAgentSessionWriteNoticeText } from '../../agent-session/agent-session-write-notice-copy'
import type { MobileStructuredAgentSessionArgs } from '../../agent-session/mobile-structured-agent-session-contract'
import { mobileStructuredHostClockOffsetMs } from '../../agent-session/mobile-structured-host-clock-offset'
import type { MobileNativeChatSendOutcome } from '../../composer/delivery/mobile-native-chat-send'
import type { MobileStructuredAgentMutate } from '../../agent-session/use-mobile-structured-agent-mutation'
import { AGENT_SESSION_PHONE_THREAD_GOAL_RUNTIME_CAPABILITY } from '../../../../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { useRouteRelaysCapability } from '../../../../worktree/execution-hosts/workspace-server-context'
import { translate } from '../../../../i18n/mobile-i18n'

export type MobileStructuredThreadGoal = {
  /** Scopes the strip's expansion to the conversation. */
  sessionKey: string
  goal: AgentSessionGoalDisplay | null
  /** `host`: the host's goal method; `agent`: only the agent's own /goal, which clears and has no pause; null: an older host refuses the phone's changes. */
  changes: 'host' | 'agent' | null
  /** A change is out, or the chat can't take one now. */
  locked: boolean
  /** The running turn, or null when idle; goal time accrues only while one runs. Host clock. */
  runningTurn: { startedAt: number | null } | null
  /** Phone clock minus host clock, for reading goal times on the host's clock. */
  hostClockOffsetMs: number
  /** As `locked`; an agent-owned clear or resume is also a message the agent must take, so it waits while the chat works. */
  clearLocked: boolean
  /** An agent-owned goal resumes through the agent's `/goal resume`. */
  agentResumes: boolean
  /** False when the change was refused or not sent; the error reaches the chat's error banner. */
  change: (change: AgentSessionThreadGoalChange) => Promise<boolean>
}

type ChatSend = (text: string) => Promise<MobileNativeChatSendOutcome>
export type MobileStructuredGoalCommands = Pick<
  StructuredAgentSessionComposerOptions,
  'changeThreadGoal'
> & {
  /** Goal mode's send: present only where the host sets goals. */
  setGoalObjective?: (objective: string) => Promise<AgentSessionThreadGoalOutcome>
}

/** The chat's goal and the composer commands that set it; the chat's send is bound after it is built. */
export function useMobileStructuredThreadGoal<TCommands extends object>(
  session: Pick<
    MobileStructuredAgentSessionArgs,
    'hostSupport' | 'enabled' | 'connected' | 'onSendError' | 'agent'
  >,
  state: Pick<StructuredAgentSessionState, 'items' | 'epoch' | 'hostClock'>,
  chat: {
    sessionKey: string
    report: {
      support: AgentSessionOptionsResult['threadGoal']
      reported: AgentSessionOptionsResult['reportedThreadGoal']
    } | null
    turnId: string | null
    /** Phone clock. */
    workingStartedAt: number | null
    working: boolean
    mutate: MobileStructuredAgentMutate
    commands: TCommands
  }
): {
  threadGoal: MobileStructuredThreadGoal | null
  commands: TCommands & MobileStructuredGoalCommands
  sendRef: { current: ChatSend }
} {
  const { onSendError } = session
  const { items: journalItems, epoch: journalEpoch } = state
  const { commands, mutate, sessionKey, turnId, workingStartedAt, working } = chat
  const support = chat.report?.support
  const reported = chat.report?.reported
  // The agent-owned clear sends through the chat, which is built after this.
  const sendRef = useRef<ChatSend>(async () => 'rejected')
  // One hook serves every chat tab, so each conversation counts only its own changes.
  const [pending, setPending] = useState<Readonly<Record<string, number>>>({})
  const report = useMemo(
    () => agentSessionThreadGoalReport({ journalItems, support, reported, journalEpoch }),
    [journalItems, support, reported, journalEpoch]
  )
  const relayed = useRouteRelaysCapability(AGENT_SESSION_PHONE_THREAD_GOAL_RUNTIME_CAPABILITY)
  const changes: MobileStructuredThreadGoal['changes'] = !report
    ? null
    : !report.hostChanges
      ? 'agent'
      : session.hostSupport?.phoneThreadGoal === true && relayed
        ? 'host'
        : null
  const agentResumes = getNativeChatAgentProfile(session.agent)?.resumesOwnGoal === true
  const apply = useCallback(
    async (next: AgentSessionThreadGoalChange): Promise<AgentSessionThreadGoalOutcome> => {
      const command = changes === 'agent' ? agentOwnedThreadGoalCommand(next, agentResumes) : null
      if (changes === null || (changes === 'agent' && command === null)) {
        return 'refused'
      }
      const count = (by: number) =>
        setPending(({ [sessionKey]: mine = 0, ...others }) =>
          mine + by > 0 ? { ...others, [sessionKey]: mine + by } : others
        )
      count(1)
      try {
        if (command !== null) {
          return (await sendRef.current(command)) !== 'rejected' ? 'accepted' : 'refused'
        }
        const result = await mutate<AgentSessionThreadGoalResult>(
          'agentSession.threadGoal',
          'agentSession.threadGoal',
          { change: next }
        )
        if (result.status === 'unknown') {
          // As on desktop, an objective it may not hold stays in the composer; the strip shows what landed.
          onSendError(
            mobileAgentSessionWriteNoticeText(
              agentSessionWriteNoticeParts({ kind: 'unconfirmed' }, 'goal'),
              translate
            )
          )
        }
        if (result.status === 'rejected' && result.failure) {
          return agentSessionThreadGoalFailureOutcome(result.failure)
        }
        return result.status === 'accepted' ? 'accepted' : 'refused'
      } finally {
        count(-1)
      }
    },
    [agentResumes, changes, mutate, onSendError, sessionKey]
  )
  const change = useCallback(
    async (next: AgentSessionThreadGoalChange) => (await apply(next)) === 'accepted',
    [apply]
  )
  const setGoalObjective = useCallback(
    (objective: string) => apply({ kind: 'set', objective }),
    [apply]
  )
  const hostClockOffsetMs = mobileStructuredHostClockOffsetMs(state.hostClock)
  const locked = (pending[sessionKey] ?? 0) > 0 || !session.enabled || !session.connected
  // The report is rebuilt on every journal append; the strip changes only when its goal does.
  const hasReport = report !== null
  const goal = report?.goal ?? null
  const clearLocked = locked || (changes === 'agent' && working)
  const threadGoal = useMemo<MobileStructuredThreadGoal | null>(
    () =>
      hasReport
        ? {
            sessionKey,
            goal,
            changes,
            locked,
            clearLocked,
            agentResumes,
            runningTurn:
              turnId === null
                ? null
                : {
                    startedAt:
                      workingStartedAt === null ? null : workingStartedAt - hostClockOffsetMs
                  },
            hostClockOffsetMs,
            change
          }
        : null,
    [
      agentResumes,
      change,
      changes,
      clearLocked,
      goal,
      hasReport,
      hostClockOffsetMs,
      locked,
      sessionKey,
      turnId,
      workingStartedAt
    ]
  )
  const goalCommands = useMemo(
    () => ({
      ...commands,
      changeThreadGoal: changes === 'host' ? change : undefined,
      setGoalObjective: changes === 'host' ? setGoalObjective : undefined
    }),
    [change, changes, commands, setGoalObjective]
  )
  return { threadGoal, commands: goalCommands, sendRef }
}

/** Binds the chat's send for the goal's agent-owned clear. */
export function useMobileStructuredThreadGoalSend(
  sendRef: { current: ChatSend },
  send: ChatSend
): void {
  useLayoutEffect(() => {
    sendRef.current = send
  }, [send, sendRef])
}
