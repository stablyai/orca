import type { Bot } from '../../../../../shared/bot-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { BotChatOpenQuestionsProp } from '../bot-items/BotChatOpenQuestionCard'
import { useBotChatOpenQuestions } from '../bot-items/use-bot-chat-open-questions'
import { NativeChatWorkerDockFrame } from '../tools/tasks/dock/NativeChatWorkerDockFrame'
import { WorkerChipPortal } from '../tools/tasks/dock/worker-chip-slot'
import { NativeChatWorkerApprovalStack } from '../worker-approvals/NativeChatWorkerApprovals'
import { useNativeChatPinnedWorkerApprovals } from '../worker-approvals/native-chat-worker-approval-feed'

/** The chat's workers in two places: the worker chip (while the chat has work), drawn over the
 *  transcript's end above everything docked; and its workers' open prompts, in the dock above
 *  the composer, whenever there are any. */
export function NativeChatStructuredDock(props: {
  part: 'chip' | 'approvals'
  hasWork: boolean
  bot?: Bot | null
  strip?: React.ReactNode
  renderStrip?: (botQuestions?: BotChatOpenQuestionsProp) => React.ReactNode
  target: RuntimeClientTarget
  party: string | null
  isVisible: boolean
}) {
  return props.part === 'chip' ? (
    <WorkerChip
      hasWork={props.hasWork}
      bot={props.bot ?? null}
      isVisible={props.isVisible}
      strip={props.strip}
      renderStrip={props.renderStrip}
    />
  ) : (
    <WorkerApprovals target={props.target} party={props.party} isVisible={props.isVisible} />
  )
}

function WorkerChip({
  hasWork,
  bot,
  isVisible,
  strip,
  renderStrip
}: {
  hasWork: boolean
  bot: Bot | null
  isVisible: boolean
  strip?: React.ReactNode
  renderStrip?: (botQuestions?: BotChatOpenQuestionsProp) => React.ReactNode
}) {
  // Subscribe inside the dock leaf so item updates re-render only the dock, never the chat pane root.
  const openQuestions = useBotChatOpenQuestions(isVisible ? bot : null)
  const botQuestions: BotChatOpenQuestionsProp | undefined =
    bot && openQuestions.items.length > 0
      ? {
          bot,
          items: openQuestions.items,
          onAnswered: openQuestions.markAnswered,
          onAnswerFailed: openQuestions.clearAnswered
        }
      : undefined
  return hasWork || botQuestions ? (
    <WorkerChipPortal>
      <NativeChatWorkerDockFrame overlay>
        {renderStrip ? renderStrip(botQuestions) : strip}
      </NativeChatWorkerDockFrame>
    </WorkerChipPortal>
  ) : null
}

function WorkerApprovals(props: {
  target: RuntimeClientTarget
  party: string | null
  isVisible: boolean
}) {
  const approvals = useNativeChatPinnedWorkerApprovals(props.target, props.party)
  return approvals.length ? (
    <NativeChatWorkerDockFrame>
      <NativeChatWorkerApprovalStack
        approvals={approvals}
        target={props.target}
        isVisible={props.isVisible}
      />
    </NativeChatWorkerDockFrame>
  ) : null
}
