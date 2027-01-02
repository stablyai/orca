import type { NativeChatFollowUpBehavior } from '#shared/native-chat/input/composer/native-chat-follow-up-behavior'
import type { NativeChatComposerImageAttachment } from '@/store/native-chat/attachments/native-chat-image-attachment'
import type { NativeChatStructuredComposerTransport } from './native-chat-structured-composer-transport'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { nativeChatImageSendBlock } from '../../attachments/chips/native-chat-image-reattach'
import {
  isStructuredAgentSessionHostCommand,
  structuredAgentSessionCommandChangesConversation
} from '#shared/agent-session/view/structured-agent-session-composer'
import type { Translate } from '../../../../i18n/use-translate'
import { translate } from '@/i18n/i18n'

type NativeChatComposerSendState = {
  /** Why Send is disabled, when the user can do something about it. */
  sendBlockedReason: string | null
  /** Nothing may be sent yet: an upload, a paste being saved, or the host holds it. */
  sendHeld: boolean
  /** This draft's Send was taken and is still going out (its side chat opening): Send shows it. */
  sendPending: boolean
  /** The draft holds text or images: while the agent works, Send takes Stop's place. */
  hasDraft: boolean
  sendButtonDisabled: boolean
  /** While the agent works: what Cmd/Ctrl+Enter would do instead of a plain send, when it differs. */
  alternateSend: NativeChatFollowUpBehavior | undefined
  /** Cmd/Ctrl+Enter on an empty composer sends the head queued card now: into the running turn, or with none running (a paused queue after Stop), as its own. */
  chordSteersHead: boolean
  /** Mid-turn sends cancel the running turn first: steer hints and previews read Interrupt & send. */
  steerInterrupts: boolean
  /** Interrupt & send is offered beside Send for this draft. */
  interruptsForMessage: boolean
  /** The agent's guess at the next prompt, shown in place of the placeholder of an empty, idle composer. */
  promptSuggestion: string | undefined
}

/** What the composer's Send/Stop button offers now, and whether it can be pressed. */
export function nativeChatComposerSendState(
  input: {
    agent: AgentType
    draft: string
    messageDelivery: boolean
    imageAttachments: readonly NativeChatComposerImageAttachment[]
    pastedTextSaving: boolean
    preparingDrop?: boolean
    disabled: boolean
    structuredTransport:
      | Pick<
          NativeChatStructuredComposerTransport,
          | 'sendOut'
          | 'sendBlockedReason'
          | 'threadGoal'
          | 'sendFollowUp'
          | 'harnessSwitch'
          | 'steerInterrupts'
          | 'interruptsForMessage'
          | 'optionSnapshot'
          | 'mcpPanel'
          | 'promptSuggestion'
        >
      | undefined
    editSession: { canSave: boolean } | undefined
    isWorking: boolean
    canStop: boolean
    /** The draft is an Orca command such as /resume, which runs without the agent. */
    orcaCommand?: boolean
    /** Goal mode submits the draft as an objective, which starts work. */
    goalMode?: boolean
    /** A picked bot chat that can't take the message, or isn't checked yet: Send waits. */
    mentionHold?: boolean
    /** Why the picked bot chat holds Send, shown on hover. */
    mentionHoldReason?: string
    /** The draft is a side question and a fork from this chat is opening: Send waits on it. */
    sideChatOpening?: boolean
    /** The draft is the side question whose Send is opening that fork: Send shows it going out. */
    sideChatSent?: boolean
  },
  t?: Translate
): NativeChatComposerSendState {
  const { structuredTransport: transport } = input
  const imageBlock = nativeChatImageSendBlock(input.imageAttachments, t)
  const sideChatHold = input.sideChatOpening === true && !input.editSession
  const sendPending = sideChatHold && input.sideChatSent === true
  const localHold =
    input.preparingDrop === true ||
    input.pastedTextSaving ||
    input.disabled ||
    imageBlock.holdsSend ||
    input.mentionHold === true ||
    sideChatHold
  const hostHold = transport?.sendBlockedReason !== undefined
  const sendHeld = localHold || hostHold
  // Like Enter, a held host still takes commands that start no turn.
  const runsWhileHostHolds =
    input.orcaCommand === true ||
    (transport !== undefined &&
      !input.messageDelivery &&
      input.goalMode !== true &&
      input.imageAttachments.length === 0 &&
      isStructuredAgentSessionHostCommand(
        input.draft,
        transport.threadGoal !== undefined,
        input.agent,
        transport.optionSnapshot,
        transport.mcpPanel !== undefined
      ) &&
      !structuredAgentSessionCommandChangesConversation(input.draft, input.agent))
  const draftHeld = localHold || (hostHold && !runsWhileHostHolds)
  // A draft left in a read-only chat must not hide Stop.
  const hasDraft =
    !(transport && input.disabled) &&
    (input.draft.trim() !== '' || input.imageAttachments.length > 0)
  // Like Enter, a typed draft sends while the agent works; only an empty one offers Stop.
  const sendButtonDisabled = input.editSession
    ? sendHeld || !input.editSession.canSave
    : input.isWorking && !hasDraft
      ? !input.canStop
      : draftHeld || !hasDraft
  // The send's own resolver, so the hint withdraws wherever Cmd/Ctrl+Enter would send no differently.
  const switchesAgent = transport?.harnessSwitch?.pickedTargetSelection !== undefined
  const followUp = switchesAgent
    ? { action: 'queue' as const, offersChoice: false }
    : transport?.sendFollowUp
  const alternateSend: NativeChatFollowUpBehavior | undefined =
    input.messageDelivery && !input.editSession && followUp?.offersChoice
      ? followUp.action === 'queue'
        ? 'steer'
        : 'queue'
      : undefined
  const translateText = t ?? translate
  return {
    // The host's reason labels Send only while it holds this draft.
    sendBlockedReason:
      (sideChatHold
        ? translateText('components.native-chat.fork.pending', 'Forking this chat…')
        : null) ??
      imageBlock.reason ??
      (input.preparingDrop
        ? translateText('components.native-chat.composer.preparingDrop', 'Preparing dropped files…')
        : null) ??
      (input.pastedTextSaving
        ? translateText('components.native-chat.composer.pasteSaving', 'Saving pasted text…')
        : null) ??
      (input.mentionHold === true
        ? (input.mentionHoldReason ??
          translateText(
            'components.native-chat.composer.mentionChecking',
            "Checking the bot's chat…"
          ))
        : null) ??
      (hostHold && !runsWhileHostHolds ? transport?.sendBlockedReason : null) ??
      null,
    sendHeld,
    sendPending,
    hasDraft,
    sendButtonDisabled,
    alternateSend,
    // Steers the head card in either follow-up mode, or when idle (paused queue); off where the chord offers no choice.
    chordSteersHead:
      input.messageDelivery &&
      !input.editSession &&
      (alternateSend !== undefined || !input.isWorking),
    steerInterrupts: transport?.steerInterrupts === true,
    interruptsForMessage: hasDraft && !draftHeld && !switchesAgent && offersInterruptSend(input),
    promptSuggestion:
      input.draft === '' &&
      input.imageAttachments.length === 0 &&
      !input.isWorking &&
      !input.disabled &&
      transport?.sendOut !== true &&
      !input.editSession &&
      input.goalMode !== true
        ? (transport?.promptSuggestion?.text ?? undefined)
        : undefined
  }
}

/** Only an ordinary message of this chat can end the turn: no edit, goal or command. */
function offersInterruptSend(input: {
  messageDelivery: boolean
  editSession: unknown
  goalMode?: boolean
  structuredTransport: { interruptsForMessage?: boolean } | undefined
}): boolean {
  return (
    input.structuredTransport?.interruptsForMessage === true &&
    input.messageDelivery &&
    !input.editSession &&
    input.goalMode !== true
  )
}
