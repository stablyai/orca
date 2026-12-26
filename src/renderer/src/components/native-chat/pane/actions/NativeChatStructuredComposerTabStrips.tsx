import { NativeChatThreadGoalBanner } from '../../session/goals/NativeChatThreadGoalBanner'
import type { StructuredAgentSessionThreadGoal } from '../../session/goals/use-structured-agent-session-thread-goal'
import type { NativeChatImageRuntimeContext } from '../../media/images/native-chat-image-runtime-context'
import { NativeChatTextAttachments } from '../../media/text/NativeChatTextAttachments'
import type { NativeChatStructuredComposerTransport } from '../../composer/submit/native-chat-structured-composer-transport'
import { NativeChatMcpTray } from '../../mcp/NativeChatMcpTray'
import { NativeChatComposerTrayStack } from '../../composer/tray/NativeChatComposerTrayStack'
import { NativeChatQueuedMessageList } from '../../queue/NativeChatQueuedMessageList'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { NativeChatPinnedPrompts } from '../../composer/pinned-prompts/NativeChatPinnedPromptButtons'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

type QueuedMessagesProps = Parameters<typeof NativeChatQueuedMessageList>[0]

/** The structured chat's unified composer tray stack: Tasks slot, Goal, MCP, and Queue. */
export function NativeChatStructuredComposerTrayStack(props: {
  hideTabStrips: boolean
  runtimeContext: NativeChatImageRuntimeContext
  controller: Pick<
    Parameters<typeof NativeChatStructuredComposerTabStrips>[0],
    'threadGoal' | 'sendsWait' | 'turnId' | 'workingStartedAt'
  >
  pane: Pick<
    Parameters<typeof NativeChatStructuredComposerTabStrips>[0],
    'isVisible' | 'target'
  > & { agent: AgentType }
  /** Set when the composer takes no messages here, and says why. */
  install: { unavailableHint?: string }
  transport: NativeChatStructuredComposerTransport
  focusComposer: () => void
  queue: QueuedMessagesProps
}): React.JSX.Element {
  const { transport } = props
  return (
    <>
      {props.hideTabStrips ||
      props.install.unavailableHint !== undefined ||
      transport.worktreeId === undefined ? null : (
        <NativeChatPinnedPrompts
          agent={props.pane.agent}
          worktreeId={transport.worktreeId}
          transport={transport}
          sendsWait={props.controller.sendsWait}
        />
      )}
      <NativeChatComposerTrayStack>
        {props.hideTabStrips ? null : (
          <NativeChatStructuredComposerTabStrips
            runtimeContext={props.runtimeContext}
            threadGoal={props.controller.threadGoal}
            transport={props.transport}
            sendsWait={props.controller.sendsWait}
            isVisible={props.pane.isVisible}
            turnId={props.controller.turnId}
            workingStartedAt={props.controller.workingStartedAt}
            target={props.pane.target}
            focusComposer={props.focusComposer}
          />
        )}
        <NativeChatQueuedMessageList {...props.queue} />
      </NativeChatComposerTrayStack>
    </>
  )
}

/** The strips on the composer's top edge: the thread goal, then `/mcp`'s tray. */
export function NativeChatStructuredComposerTabStrips(props: {
  target: RuntimeClientTarget
  focusComposer: () => void
  runtimeContext: NativeChatImageRuntimeContext
  threadGoal: StructuredAgentSessionThreadGoal | null | undefined
  transport: NativeChatStructuredComposerTransport
  sendsWait: boolean
  isVisible: boolean
  turnId: string | null
  workingStartedAt: number | null | undefined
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
  sendsWait: boolean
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
      sendUnavailable={transport.sendOut === true || props.sendsWait}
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
