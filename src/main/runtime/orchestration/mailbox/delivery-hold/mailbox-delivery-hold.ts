import type { BackgroundStartHold } from '../../../agent-session/records/agent-session-background-start-hold'
import { orchestrationCheckMailboxFlag } from '../formatting/message-formatting'
import type { OrchestrationCliCommand } from '../../workers/launch/orchestration-cli-command'
import type { AgentSessionUsageLimitContinue } from '../../../../../shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue-wire'
import { TERMINAL_TURN_STOP_HOLD_MS } from '../../../terminal/stop/terminal-turn-stops'
import { formatUsageLimitResetClock } from '../../../../../shared/agent-session/failures/agent-session-usage-limit'

/** Why mail to a worker is not delivered right now, read from the same gates that hold it, so a send
 *  receipt says only what is true at send time. Null means delivery would go ahead. */

export type MailboxDeliveryHold =
  | {
      kind: 'asleep'
      agentName: string
      openTab: boolean
      failed?: boolean
      liveShell?: boolean
      waking?: boolean
      resuming?: boolean
      workspaceName?: string
    }
  /** Orca pressed the worker's Stop key for `send --interrupt` and holds its typing until that turn ends. */
  | { kind: 'stopping' }
  /** A terminal dialog only a person can answer. */
  | { kind: 'prompt' }
  /** agy's feedback survey replaced its composer and would take typed mail as its answer. */
  | { kind: 'feedback-survey' }
  /** Claude's agent-view plugin shows a background subagent's transcript, which would take the typed wake. */
  | { kind: 'open-subagent' }
  /** A person dictates into the worker's input box. Typed mail ends the recording. */
  | { kind: 'dictation' }
  /** Typed text in the worker's terminal that delivery would submit with the mail. */
  | { kind: 'draft' }
  /** The worker's terminal is still restoring after a restart, so a draft cannot be ruled out yet. */
  | { kind: 'restoring' }
  /** The worker's own status says it is blocked (for example on a permission it asked for). */
  | { kind: 'blocked'; reason: string }
  /** A program Orca does not recognize is running; typed mail would reach it as input. */
  | { kind: 'busy-program' }
  /** Something on the worker's screen refuses typed input (a menu, a picker, a dialog). */
  | { kind: 'overlay' }
  /** The worker has not settled at its prompt (a permission request, a question, or output still arriving). */
  | { kind: 'unsettled' }
  /** No live status shows an agent in this terminal that takes typed input, so no note is typed for now. */
  | { kind: 'unverified'; terminal: string }
  /** The terminal is open but cannot read this mailbox (it reads only its Task's mail). */
  | { kind: 'unreachable'; terminal: string }
  /** The terminal's own check reads another mailbox (`reads`; null when no local sender can reach it). */
  | { kind: 'not-read'; terminal: string; reads: string | null }
  /** The chat accepts the mail into its queue behind an open prompt or question. */
  | { kind: 'behind-prompt' }
  /** The chat is detached from its agent, or not attached here; the mail waits for it. */
  | { kind: 'detached' }
  /** The chat refuses new messages for now. */
  | { kind: 'refused'; reason: string }
  /** The chat runs in a WSL distro that mail must not start. */
  | ({ kind: 'distro' } & BackgroundStartHold)
  /** The chat's last turn failed; agent mail waits for its next turn. `usageLimit` is set when that
   *  turn stopped at a usage limit, with Orca's automatic continue as the host publishes it. */
  | { kind: 'failed-turn'; usageLimit?: UsageLimitHold }

/** A usage-limited chat's automatic continue; `state: 'none'` when Orca has none to promise.
 *  `off` names why: the setting, a sleeping workspace (which continues once it wakes), or neither. */
export type UsageLimitHold =
  | (Pick<AgentSessionUsageLimitContinue, 'state' | 'resetsAt' | 'continueAt' | 'switchResetAt'> & {
      off?: UsageLimitContinueOff
    })
  | { state: 'none' }

export type UsageLimitContinueOff = 'setting' | 'asleep' | 'other'

/** What a chat's mail admission would do with a message now; null when the chat cannot be read. */
export type ChatMailAdmitFacts =
  | { attached: false }
  | {
      attached: true
      fenced: boolean
      refusal: string | null
      behindPrompt: boolean
      /** A turn is running, read in the same snapshot; absent where the reader doesn't say. */
      turnRunning?: boolean
      distroHold?: BackgroundStartHold
      /** Agent mail is held behind the chat's failed last turn (see `failed-turn`). */
      failedTurn?: { usageLimit?: UsageLimitHold }
    }

export type MailboxDeliveryHoldReaders = {
  /** The chat a mailbox's mail reaches, if a chat holds it. */
  chatSessionFor: (mailbox: string) => string | null
  readChatAdmit: (sessionId: string) => Promise<ChatMailAdmitFacts | null>
  /** The hold of the terminal a mailbox's pointer is typed into; null when none holds it or none would. */
  readTerminalHold: (mailbox: string) => Promise<MailboxDeliveryHold | null>
}

/** The chat pointer's own admission order: no fence or no attachment parks, a refusal parks, and an
 *  open prompt queues the mail where the agent sees it only once the prompt is answered. */
export function chatMailHold(facts: ChatMailAdmitFacts): MailboxDeliveryHold | null {
  if (!facts.attached || !facts.fenced) {
    return { kind: 'detached' }
  }
  if (facts.refusal) {
    return { kind: 'refused', reason: facts.refusal }
  }
  if (facts.distroHold) {
    return { kind: 'distro', ...facts.distroHold }
  }
  if (facts.behindPrompt) {
    return { kind: 'behind-prompt' }
  }
  return facts.failedTurn ? { kind: 'failed-turn', ...facts.failedTurn } : null
}

export async function readMailboxDeliveryHold(
  mailbox: string,
  readers: MailboxDeliveryHoldReaders
): Promise<MailboxDeliveryHold | null> {
  const sessionId = readers.chatSessionFor(mailbox)
  if (sessionId) {
    // An unreadable chat proves nothing either way.
    const facts = await readers.readChatAdmit(sessionId)
    return facts ? chatMailHold(facts) : null
  }
  return readers.readTerminalHold(mailbox)
}

export function describeMailboxDeliveryHold(
  recipient: string,
  hold: MailboxDeliveryHold,
  receiverCli: OrchestrationCliCommand = 'orca'
): string {
  switch (hold.kind) {
    case 'asleep':
      if (hold.waking || hold.resuming) {
        return `Queued. Orca is ${hold.waking ? 'waking' : 'resuming'} ${hold.agentName}; the message will be delivered when it's back.`
      }
      if (hold.liveShell) {
        return `Queued. Re-run ${hold.agentName} in that terminal; the message is waiting.`
      }
      return hold.failed
        ? `Queued. Orca couldn't resume ${hold.agentName} in ${hold.workspaceName ?? 'its workspace'} because the agent didn't reconnect; open its tab to try again. The message is waiting.`
        : `Queued. Open ${hold.openTab ? 'its tab' : (hold.workspaceName ?? 'its workspace')} to resume ${hold.agentName}; the message is waiting.`
    case 'stopping':
      return `Queued. The message waits for ${recipient}'s current turn to end (${TERMINAL_TURN_STOP_HOLD_MS / 1000} seconds at most), then is delivered as normal mail.`
    case 'prompt':
      return `Queued. ${recipient} is at a prompt that needs a person; delivery is held while it stays open.`
    case 'feedback-survey':
      return `Queued. ${recipient} is showing agy's feedback survey, which would take typed input as its answer; delivery is held until a person answers or skips it.`
    case 'open-subagent':
      return `Queued. ${recipient} is showing a Claude background subagent's transcript; delivery is held until it returns to the main conversation.`
    case 'dictation':
      return `Queued. Someone is dictating a message in ${recipient}'s terminal; delivery is held until the dictation ends.`
    case 'draft':
      return `Queued. ${recipient}'s terminal has typed text that is not sent yet; delivery is held until it is sent or cleared.`
    case 'restoring':
      return `Queued. ${recipient}'s terminal is still restoring; delivery waits until Orca can read it.`
    case 'blocked':
      return `Queued. ${recipient} is blocked (${hold.reason}); delivery is held until that clears.`
    case 'busy-program':
      return `Queued. ${recipient}'s terminal is running a program Orca does not type into; delivery waits until the agent is back at its prompt.`
    case 'overlay':
      return `Queued. ${recipient}'s screen shows something that refuses typed input; delivery waits until it closes.`
    case 'unsettled':
      return `Queued. ${recipient} has not settled at its prompt (an open request or question, or output still arriving); delivery waits until it does.`
    case 'unverified':
      return `Queued. Orca can't notify the agent in ${hold.terminal} right now with the evidence it has. The agent in ${hold.terminal} can read it by running \`${receiverCli} orchestration check${orchestrationCheckMailboxFlag(recipient)} --terminal ${hold.terminal}\` in its own terminal; don't run this yourself or type into its terminal. Orca will notify it once it can verify the agent accepts input; if it needs the message sooner, tell the user.`
    case 'unreachable':
      return `Queued for ${hold.terminal}, but it can't be read in that terminal: it only reads its Task's mail. Message its coordinator instead.`
    case 'not-read':
      return hold.reads
        ? `Queued for ${recipient}, but the agent in ${hold.terminal} reads ${mailboxOwnerRole(hold.reads)}, so Orca won't notify it of this message and its own check won't read it. Message ${hold.terminal} directly instead.`
        : `Queued for ${recipient}, but the agent in ${hold.terminal} can't read this mailbox there, so Orca won't notify it of this message. Tell the user instead.`
    case 'behind-prompt':
      return `Queued behind an open prompt; ${recipient} sees it after the prompt is answered.`
    case 'detached':
      return `Queued. ${recipient}'s chat is not attached to its agent; delivery waits until it is.`
    case 'refused':
      return `Queued. ${recipient}'s chat refuses new messages for now (${hold.reason}); delivery is retried when that changes.`
    case 'distro':
      return describeDistroHold(recipient, hold)
    case 'failed-turn':
      return describeFailedTurnHold(recipient, hold.usageLimit)
  }
}

export type PermanentlyUnreadableMailboxHold = Extract<
  MailboxDeliveryHold,
  { kind: 'unreachable' | 'not-read' }
>
export type ImmediateDeliveryHold =
  | MailboxDeliveryHold
  | { kind: 'busy' }
  | { kind: 'unreadable-chat' }

export function isPermanentlyUnreadableHold(
  hold: ImmediateDeliveryHold | null | undefined
): hold is PermanentlyUnreadableMailboxHold {
  return hold?.kind === 'unreachable' || hold?.kind === 'not-read'
}

export function describeUnreadableMailboxRefusal(
  recipient: string,
  hold: PermanentlyUnreadableMailboxHold
): string {
  if (hold.kind === 'unreachable') {
    return `${hold.terminal} can't read mail sent to this mailbox: it only reads its Task's mail. Message its coordinator instead. No message was sent.`
  }
  return hold.reads
    ? `${recipient} can't be read by ${hold.terminal}: it reads ${mailboxOwnerRole(hold.reads)}, so Orca won't notify it and its own check won't read it. Message ${hold.terminal} directly instead. No message was sent.`
    : `${recipient} can't be read in ${hold.terminal}, so Orca won't notify it. Tell the user instead. No message was sent.`
}

const STATIC_IMMEDIATE_HOLD_REASONS = {
  busy: 'it is busy with an active turn',
  stopping: 'it is stopping its current turn',
  'unreadable-chat': 'its chat session state could not be verified as idle',
  prompt: 'it is waiting at a prompt that needs a person',
  'open-subagent': "it is showing a Claude background subagent's transcript",
  'feedback-survey': 'its terminal is showing a feedback survey',
  dictation: 'someone is dictating a message in its terminal',
  draft: 'its terminal has unsent typed text',
  restoring: 'its terminal is still restoring',
  'busy-program': 'its terminal is running another program',
  overlay: 'its screen shows a dialog or menu refusing input',
  unsettled: 'it has not settled at its prompt',
  unverified: 'Orca cannot verify that its agent is idle and taking input',
  'behind-prompt': 'it is waiting behind an open prompt',
  distro: 'it runs in a WSL distro that Orca cannot use for agent mail right now',
  detached: 'it is not attached to a live session or terminal',
  'failed-turn': 'its last turn failed or hit a usage limit'
} as const

export function describeImmediateDeliveryRefusal(
  recipient: string,
  hold: ImmediateDeliveryHold
): string {
  if (isPermanentlyUnreadableHold(hold)) {
    return describeUnreadableMailboxRefusal(recipient, hold)
  }
  const why =
    hold.kind === 'asleep'
      ? `${hold.agentName} is asleep`
      : hold.kind === 'blocked'
        ? `it is blocked (${hold.reason})`
        : hold.kind === 'refused'
          ? `its chat refuses new messages (${hold.reason})`
          : STATIC_IMMEDIATE_HOLD_REASONS[hold.kind]
  return `Immediate delivery to ${recipient} was refused because ${why}. Use default queued delivery, --interrupt for a supported chat worker, or wait until it is idle. No message was sent.`
}

const CORROBORATED_TERMINAL_HOLDS = new Set<MailboxDeliveryHold['kind']>([
  'prompt',
  'feedback-survey',
  'open-subagent',
  'dictation',
  'draft',
  'blocked',
  'overlay'
])

/** Shared terminal delivery-hold classifier for both queued receipts and immediate-mode admission. */
export function classifyTerminalMailboxHold(
  terminal: {
    handle: string
    lastAgentStatus: string | null
    lastAgentStatusObservedLive: boolean
  } | null,
  notRead: PermanentlyUnreadableMailboxHold | null,
  refusal: MailboxDeliveryHold | 'no-terminal' | null,
  immediate: boolean,
  takingInput: boolean
): ImmediateDeliveryHold | null {
  if (!terminal) {
    return immediate ? { kind: 'detached' } : null
  }
  if (notRead) {
    return notRead
  }
  if (refusal === 'no-terminal') {
    return immediate ? { kind: 'detached' } : null
  }
  if (immediate && refusal) {
    return refusal
  }
  if (immediate && terminal.lastAgentStatusObservedLive && terminal.lastAgentStatus === 'working') {
    return { kind: 'busy' }
  }
  if (takingInput) {
    return refusal
  }
  return refusal && CORROBORATED_TERMINAL_HOLDS.has(refusal.kind)
    ? refusal
    : { kind: 'unverified', terminal: terminal.handle }
}

function mailboxOwnerRole(mailbox: string): string {
  return mailbox.startsWith('run:')
    ? `its Run's mail (${mailbox})`
    : mailbox.startsWith('dispatch:')
      ? `its Task's mail (${mailbox})`
      : 'only its own mail'
}

function describeDistroHold(recipient: string, { distro, state }: BackgroundStartHold): string {
  const where = distro ? `the WSL distro ${distro}` : 'a WSL distro'
  if (state === 'offline') {
    return `Queued. ${recipient} runs in ${where}, and its project is offline in Orca. Starting the distro does not change that; Orca delivers this once the project is back. If you need an answer sooner, tell the user.`
  }
  const why = state === 'stopped' ? 'is not running' : 'Orca cannot confirm is running'
  return `Queued. ${recipient} runs in ${where}, which ${why}. Orca does not start a distro for agent mail; it delivers this once the distro runs. If you need an answer sooner, ask the user to start it.`
}

function describeFailedTurnHold(recipient: string, limit: UsageLimitHold | undefined): string {
  if (!limit) {
    return `Queued. ${recipient}'s last turn failed; delivery waits until a person continues the chat.`
  }
  if (limit.state === 'scheduled') {
    const at = formatUsageLimitResetClock(limit.switchResetAt ?? limit.continueAt ?? limit.resetsAt)
    return `Queued. ${recipient} stopped at its usage limit; Orca continues it at ${at}, then delivers this.`
  }
  if (limit.state === 'off' && limit.off === 'asleep') {
    return `Queued. ${recipient} stopped at its usage limit while its workspace sleeps; Orca can continue it once the workspace wakes, then delivers this.`
  }
  if (limit.state === 'off' && limit.off !== 'setting') {
    return `Queued. ${recipient} stopped at its usage limit and Orca has not scheduled a continue for it; delivery waits until the chat continues.`
  }
  const why = {
    none: 'Orca has no reset time to promise',
    off: 'automatic continue is off in Settings',
    cancelled: 'automatic continue was cancelled for this chat',
    failed: 'automatic continue gave up on this chat'
  }[limit.state]
  return `Queued. ${recipient} stopped at its usage limit and ${why}. If delivery still waits once the workspace is awake and quota is available, a person may need to continue the chat.`
}
