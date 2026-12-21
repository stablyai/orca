import { NativeChatThreadGoalBanner } from '../../session/goals/NativeChatThreadGoalBanner'
import type { StructuredAgentSessionThreadGoal } from '../../session/goals/use-structured-agent-session-thread-goal'
import type { NativeChatImageRuntimeContext } from '../../media/images/native-chat-image-runtime-context'
import { NativeChatTextAttachments } from '../../media/text/NativeChatTextAttachments'
import type { NativeChatStructuredComposerTransport } from '../../composer/submit/native-chat-structured-composer-transport'
import { NativeChatMcpTray } from '../../mcp/NativeChatMcpTray'
import { NativeChatComposerTrayStack } from '../../composer/tray/NativeChatComposerTrayStack'
import { NativeChatQueuedMessageList } from '../../queue/NativeChatQueuedMessageList'
import type { SwarmBoardTab } from '../../swarm/SwarmBoardSheet'
import { SwarmStatusStrip } from '../../swarm/SwarmStatusStrip'
import type { UseSwarmBoardStateResult } from '../../swarm/use-swarm-board-state'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

type QueuedMessagesProps = Parameters<typeof NativeChatQueuedMessageList>[0]

/** The structured chat's unified composer tray stack: Tasks slot, Goal, Swarm, MCP, and Queue. */
export function NativeChatStructuredComposerTrayStack(props: {
  hideTabStrips: boolean
  runtimeContext: NativeChatImageRuntimeContext
  controller: Pick<
    Parameters<typeof NativeChatStructuredComposerTabStrips>[0],
    'threadGoal' | 'isWorking' | 'turnId' | 'workingStartedAt'
  >
  pane: Pick<Parameters<typeof NativeChatStructuredComposerTabStrips>[0], 'isVisible' | 'target'>
  transport: NativeChatStructuredComposerTransport
  focusComposer: () => void
  queue: QueuedMessagesProps
  swarmState?: UseSwarmBoardStateResult
  onOpenSwarmBoard?: (initialTab?: SwarmBoardTab) => void
  onSelectSwarmMember?: (memberName: string, conversationId: string) => void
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
          target={props.pane.target}
          focusComposer={props.focusComposer}
          swarmState={props.swarmState}
          onOpenSwarmBoard={props.onOpenSwarmBoard}
          onSelectSwarmMember={props.onSelectSwarmMember}
        />
      )}
      <NativeChatQueuedMessageList {...props.queue} />
    </NativeChatComposerTrayStack>
  )
}

/** The strips on the composer's top edge: the thread goal, Swarm status, then `/mcp`'s tray. */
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
  swarmState?: UseSwarmBoardStateResult
  onOpenSwarmBoard?: (initialTab?: SwarmBoardTab) => void
  onSelectSwarmMember?: (memberName: string, conversationId: string) => void
}): React.JSX.Element {
  const mcpPanel = props.transport.mcpPanel
  return (
    <>
      <NativeChatStructuredGoalStrip {...props} sessionId={props.transport.sessionId} />
      {props.swarmState?.hasSwarm && props.swarmState.snapshot && props.onOpenSwarmBoard ? (
        <SwarmStatusStrip
          snapshot={props.swarmState.snapshot}
          onOpenBoard={props.onOpenSwarmBoard}
          onSelectMember={props.onSelectSwarmMember}
        />
      ) : null}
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
}): React.JSX.Element | null {
  const { threadGoal, transport } = props
  if (!threadGoal?.goal) {
    return null
  }
  // A host held for its permission mode takes no turn, and resuming or clearing a goal starts one.
  const startsHeld = transport.sendBlockedReason !== undefined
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
      runningTurn={props.turnId === null ? null : { startedAt: props.workingStartedAt ?? null }}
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
