import { useState } from 'react'
import { NativeChatThreadGoalBanner } from '../../session/goals/NativeChatThreadGoalBanner'
import type { StructuredAgentSessionThreadGoal } from '../../session/goals/use-structured-agent-session-thread-goal'
import type { NativeChatImageRuntimeContext } from '../../media/images/native-chat-image-runtime-context'
import { NativeChatTextAttachments } from '../../media/text/NativeChatTextAttachments'
import type { NativeChatStructuredComposerTransport } from '../../composer/submit/native-chat-structured-composer-transport'
import { NativeChatMcpTray } from '../../mcp/NativeChatMcpTray'
import { NativeChatComposerTrayStack } from '../../composer/tray/NativeChatComposerTrayStack'
import { NativeChatQueuedMessageList } from '../../queue/NativeChatQueuedMessageList'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { StructuredAgentHostClock } from '../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import {
  stepStructuredAgentGoalClock,
  type StructuredAgentGoalClockLatch
} from '../../../../../../shared/native-chat/transcript/turns/structured-agent-goal-clock-anchor'

type QueuedMessagesProps = Parameters<typeof NativeChatQueuedMessageList>[0]

/** The structured chat's unified composer tray stack: Tasks slot, Goal, MCP, and Queue. */
export function NativeChatStructuredComposerTrayStack(props: {
  hideTabStrips: boolean
  runtimeContext: NativeChatImageRuntimeContext
  controller: Pick<
    Parameters<typeof NativeChatStructuredComposerTabStrips>[0],
    'threadGoal' | 'isWorking' | 'turnId' | 'workingStartedAt' | 'hostClock' | 'goalContinues'
  >
  pane: Pick<Parameters<typeof NativeChatStructuredComposerTabStrips>[0], 'isVisible' | 'target'>
  transport: NativeChatStructuredComposerTransport
  focusComposer: () => void
  queue: QueuedMessagesProps
}): React.JSX.Element {
  return (
    <NativeChatComposerTrayStack>
      {props.hideTabStrips ? null : (
        <NativeChatStructuredComposerTabStrips
          runtimeContext={props.runtimeContext}
          threadGoal={props.controller.threadGoal}
          transport={props.transport}
          isWorking={props.controller.isWorking}
          isVisible={props.pane.isVisible}
          turnId={props.controller.turnId}
          workingStartedAt={props.controller.workingStartedAt}
          hostClock={props.controller.hostClock}
          goalContinues={props.controller.goalContinues}
          target={props.pane.target}
          focusComposer={props.focusComposer}
        />
      )}
      <NativeChatQueuedMessageList {...props.queue} />
    </NativeChatComposerTrayStack>
  )
}

/** The strips on the composer's top edge: the thread goal, then `/mcp`'s tray. */
export function NativeChatStructuredComposerTabStrips(props: {
  target: RuntimeClientTarget
  focusComposer: () => void
  runtimeContext: NativeChatImageRuntimeContext
  threadGoal: StructuredAgentSessionThreadGoal | null | undefined
  transport: NativeChatStructuredComposerTransport
  isWorking: boolean
  isVisible: boolean
  turnId: string | null
  workingStartedAt: number | null | undefined
  hostClock?: StructuredAgentHostClock
  goalContinues?: boolean
}): React.JSX.Element {
  const mcpPanel = props.transport.mcpPanel
  return (
    <>
      <NativeChatStructuredGoalStrip {...props} sessionId={props.transport.sessionId} />
      {mcpPanel?.isOpen && !props.transport.sessionPending ? (
        <NativeChatMcpTray
          sessionId={props.transport.sessionId}
          target={props.target}
          agent={mcpPanel.agent}
          agentLabel={mcpPanel.agentLabel}
          opens={mcpPanel.opens}
          onClose={() => {
            mcpPanel.close()
            props.focusComposer()
          }}
        />
      ) : null}
    </>
  )
}

function NativeChatStructuredGoalStrip(props: {
  sessionId: string
  runtimeContext: NativeChatImageRuntimeContext
  threadGoal: StructuredAgentSessionThreadGoal | null | undefined
  transport: NativeChatStructuredComposerTransport
  isWorking: boolean
  isVisible: boolean
  turnId: string | null
  workingStartedAt: number | null | undefined
  hostClock?: StructuredAgentHostClock
  goalContinues?: boolean
}): React.JSX.Element | null {
  const { threadGoal, transport } = props
  const goal = threadGoal?.goal
  const goalContinues =
    goal?.continues === true && goal.status === 'active' && props.goalContinues === true
  const [goalClockLatch, setGoalClockLatch] = useState<StructuredAgentGoalClockLatch | null>(null)
  const goalClock = stepStructuredAgentGoalClock({
    key:
      goalContinues && goal
        ? `${props.sessionId}:${goal.createdAt}:${goal.continuedAt ?? ''}:${goal.objective}`
        : null,
    hostStartedAt: goalContinues ? goal?.continuedAt : undefined,
    now: Date.now,
    hostClock: props.hostClock,
    latch: goalClockLatch
  })
  if (goalClock.latch !== goalClockLatch) {
    setGoalClockLatch(goalClock.latch)
  }
  if (!threadGoal?.goal) {
    return null
  }
  // A host held for its permission mode takes no turn, and resuming or clearing a goal starts one.
  const startsHeld = transport.sendBlockedReason !== undefined
  const runningTurn = goalContinues
    ? { startedAt: goalClock.startedAt, continues: true as const }
    : props.turnId !== null
      ? { startedAt: props.workingStartedAt ?? null }
      : null
  return (
    <NativeChatThreadGoalBanner
      key={props.sessionId}
      goal={threadGoal.goal}
      objectiveContent={
        <NativeChatTextAttachments
          content={threadGoal.goal.objective}
          structured
          runtimeContext={props.runtimeContext}
          renderText={(text) => text}
        />
      }
      pending={threadGoal.pending}
      hostChanges={threadGoal.hostChanges}
      agentResumes={threadGoal.agentResumes}
      sendUnavailable={transport.sendOut === true || props.isWorking}
      startsHeld={startsHeld}
      isVisible={props.isVisible}
      runningTurn={runningTurn}
      onChange={(change) => {
        const startsTurn =
          change.kind === 'set' ||
          (change.kind === 'status' && change.status === 'active') ||
          (change.kind === 'clear' && !threadGoal.hostChanges)
        if (startsHeld && startsTurn) {
          return
        }
        if (!threadGoal.hostChanges) {
          transport.onSubmitted?.()
        }
        void threadGoal.change(change)
      }}
    />
  )
}
