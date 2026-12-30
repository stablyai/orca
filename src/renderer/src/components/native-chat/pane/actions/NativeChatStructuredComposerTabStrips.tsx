import type { useStructuredAgentSession } from '../../session/structured/use-structured-agent-session'
import { useTranslate } from '@/i18n/use-translate'
import { SavedQuestionList } from '../../composer/saved/SavedQuestionList'
import { useSavedQuestions } from '../../composer/saved/use-saved-questions'
import { CollapsePresence } from '@/components/ui/collapse'
import { NativeChatThreadGoalBanner } from '../../session/goals/NativeChatThreadGoalBanner'
import type { StructuredAgentSessionThreadGoal } from '../../session/goals/use-structured-agent-session-thread-goal'
import type { NativeChatImageRuntimeContext } from '../../media/images/native-chat-image-runtime-context'
import { NativeChatTextAttachments } from '../../media/text/NativeChatTextAttachments'
import type { NativeChatStructuredComposerTransport } from '../../composer/submit/native-chat-structured-composer-transport'
import { NativeChatMcpTray } from '../../mcp/NativeChatMcpTray'
import { NativeChatComposerTrayStack } from '../../composer/tray/NativeChatComposerTrayStack'
import { NativeChatQueuedMessageList } from '../../queue/NativeChatQueuedMessageList'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { agentSessionThreadGoalStatusLabel } from '#shared/agent-session/view/agent-session-thread-goal-presentation'

type QueuedMessagesProps = Parameters<typeof NativeChatQueuedMessageList>[0]

/** The structured chat's unified composer tray stack: Tasks slot, Goal, MCP, and Queue. */
export function NativeChatStructuredComposerTrayStack(props: {
  hideTabStrips: boolean
  runtimeContext: NativeChatImageRuntimeContext
  controller: Pick<
    ReturnType<typeof useStructuredAgentSession>,
    | 'threadGoal'
    | 'sendsWait'
    | 'turnId'
    | 'workingStartedAt'
    | 'submissions'
    | 'isWorking'
    | 'readCurrent'
  >
  pane: Pick<Parameters<typeof NativeChatStructuredComposerTabStrips>[0], 'isVisible' | 'target'>
  transport: NativeChatStructuredComposerTransport
  focusComposer: () => void
  queue: QueuedMessagesProps
}): React.JSX.Element {
  const t = useTranslate()
  const { transport, controller } = props
  const blocked =
    transport.sendBlockedReason ??
    (controller.isWorking || controller.sendsWait || transport.sendOut || props.hideTabStrips
      ? t(
          'components.native-chat.savedQuestions.busy',
          'The agent is busy. Send manually after the reply.'
        )
      : !controller.readCurrent ||
          !transport.questionEpoch ||
          transport.harnessSwitch?.pickedTargetSelection
        ? t(
            'components.native-chat.savedQuestions.wait',
            'Wait for the current chat and agent to be ready.'
          )
        : undefined)
  const forkBlocked =
    transport.sendBlockedReason ??
    (!controller.readCurrent ||
    !transport.questionEpoch ||
    props.hideTabStrips ||
    transport.harnessSwitch?.pickedTargetSelection
      ? t(
          'components.native-chat.savedQuestions.wait',
          'Wait for the current chat and agent to be ready.'
        )
      : !transport.sideChat
        ? t('components.native-chat.savedQuestions.noFork', 'This chat does not support forks.')
        : transport.sideChat.notReadyReason)
  const saved = useSavedQuestions(transport, controller.submissions, !!blocked, forkBlocked)
  return (
    <NativeChatComposerTrayStack>
      <NativeChatStructuredComposerTabStrips
        hidden={props.hideTabStrips}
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
      <NativeChatQueuedMessageList {...props.queue} sharingRoom={saved.rows.length > 0} />
      {saved.rows.length || saved.failed ? (
        <SavedQuestionList
          {...saved}
          editAttachTo={props.queue.editAttachTo}
          focusComposer={props.focusComposer}
          queueEditing={!!props.queue.controller.editor}
          epoch={transport.questionEpoch}
          floor={transport.questionFloor}
          queued={props.queue.controller.cards.length}
          blocked={blocked}
        />
      ) : null}
    </NativeChatComposerTrayStack>
  )
}

/** The strips on the composer's top edge: the thread goal, then `/mcp`'s tray. */
export function NativeChatStructuredComposerTabStrips(props: {
  hidden?: boolean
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
  const { mcpPanel, sessionId } = props.transport
  const mcpOpen = !props.hidden && Boolean(mcpPanel?.isOpen && !props.transport.sessionPending)
  return (
    <>
      <NativeChatStructuredGoalStrip {...props} sessionId={sessionId} />
      <div data-composer-tray-item="">
        {/* Keyed so another session's tray never closes over this one. */}
        <CollapsePresence key={sessionId} value={mcpOpen && mcpPanel ? mcpPanel : null}>
          {(panel) => (
            <NativeChatMcpTray
              key={panel.opens}
              sessionId={sessionId}
              target={props.target}
              agent={panel.agent}
              agentLabel={panel.agentLabel}
              opens={panel.opens}
              onClose={() => {
                panel.close()
                props.focusComposer()
              }}
            />
          )}
        </CollapsePresence>
      </div>
    </>
  )
}

function NativeChatStructuredGoalStrip(props: {
  hidden?: boolean
  sessionId: string
  runtimeContext: NativeChatImageRuntimeContext
  threadGoal: StructuredAgentSessionThreadGoal | null | undefined
  transport: NativeChatStructuredComposerTransport
  sendsWait: boolean
  isVisible: boolean
  turnId: string | null
  workingStartedAt: number | null | undefined
}): React.JSX.Element {
  const { threadGoal, transport } = props
  const activeGoal =
    !props.hidden &&
    threadGoal?.goal &&
    agentSessionThreadGoalStatusLabel(threadGoal.goal.status, props.turnId !== null) !== null
      ? threadGoal.goal
      : null
  // A host held for its permission mode takes no turn, and resuming or clearing a goal starts one.
  const startsHeld = transport.sendBlockedReason !== undefined
  return (
    <div data-composer-tray-item="">
      <CollapsePresence
        key={props.sessionId}
        value={activeGoal && threadGoal ? { goal: activeGoal, threadGoal } : null}
      >
        {({ goal, threadGoal }) => (
          <NativeChatThreadGoalBanner
            goal={goal}
            objectiveContent={
              <NativeChatTextAttachments
                content={goal.objective}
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
            runningTurn={
              props.turnId === null ? null : { startedAt: props.workingStartedAt ?? null }
            }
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
        )}
      </CollapsePresence>
    </div>
  )
}
