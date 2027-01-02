// Never show refusal.message: emitters use log prose/markers (test census). Choose by named reason, else code, naming causes only when all emitters agree.
// Keep facts until display so saved state contains no copy. Retry is the sending control, except phone sends return to its composer; retryable history opens name a retry unless the surface supplies one.

import {
  agentSessionFailureSentence,
  type AgentSessionFailureWordsContext
} from './agent-session-failure-words'
import {
  AGENT_SESSION_HISTORY_UNREAD_CAUSES,
  AGENT_SESSION_WRITE_NOTICE_COPY,
  type AgentSessionWriteNoticePart,
  type AgentSessionWriteNoticeSentence
} from './agent-session-write-notice-copy'
import {
  agentSessionRefusalNamesTooOldCli,
  parseAgentSessionWriteFailure,
  type AgentSessionWriteFailure,
  type AgentSessionWriteKind,
  type AgentSessionWriteRefusal
} from './agent-session-write-failure'
import {
  agentSessionPickUnavailablePart,
  agentSessionRefusalAgentContext,
  agentSessionRefusalReasonWords,
  type AgentSessionRefusalHolder
} from './agent-session-refusal-reason-words'
import type { AgentSessionFailureKind } from './agent-session-failure'
import { expiredAttachmentsSentence } from './agent-session-attachment-failure-words'
import { promptAnswerProblemSentence } from './agent-session-prompt-answer-words'
import type { AgentSessionFailureSay } from './agent-session-failure-copy'
import { agentSessionExpiredAttachmentNames } from './agent-session-expired-attachments'

const NOT_DONE: Record<AgentSessionWriteKind, AgentSessionWriteNoticeSentence> = {
  'read-history': 'notDoneReadHistory',
  send: 'notDoneSend',
  'composer-send': 'notDoneSend',
  stop: 'notDoneStop',
  'stop-task': 'notDoneStopTask',
  'stop-tasks': 'notDoneStopTasks',
  answer: 'notDoneAnswer',
  option: 'notDoneOption',
  command: 'notDoneCommand',
  'queued-edit': 'notDoneQueuedEdit',
  clear: 'notDoneCommand',
  compact: 'notDoneCommand',
  goal: 'notDoneGoalChangeIncomplete'
}

/** Share actionable wording for /clear and /compact blocked by running work. */
const COMMAND_WHILE_WORKING: Partial<
  Record<AgentSessionWriteKind, Partial<Record<string, AgentSessionWriteNoticeSentence[]>>>
> = {
  clear: {
    turnActive: ['agentStillWorking', 'runClearWhenDone'],
    messagesUnsettled: ['agentStillWorking', 'runClearWhenDone'],
    promptPending: ['clearAfterAnswer']
  },
  compact: {
    turnActive: ['agentStillWorking', 'runCompactWhenDone'],
    messagesUnsettled: ['agentStillWorking', 'runCompactWhenDone'],
    promptPending: ['compactAfterAnswer']
  }
}

/** For retryable writes, name how only on the phone, whose message returns to the composer; other surfaces retry with the sending control. */
export function agentSessionWriteNotDoneParts(
  write: AgentSessionWriteKind
): AgentSessionWriteNoticeSentence[] {
  return write === 'composer-send' ? ['notDoneSend', 'tryAgainComposerSend'] : [NOT_DONE[write]]
}

/** A cause, and that the request did not happen unless the cause already says so. */
function causeParts(
  cause: AgentSessionWriteNoticeSentence,
  write: AgentSessionWriteKind
): AgentSessionWriteNoticeSentence[] {
  // Says the request didn't happen, but a read asked for nothing "this" could name.
  if (cause === 'notAvailable') {
    return write === 'read-history' ? [NOT_DONE[write]] : [cause]
  }
  // Only a queued message's Send gives this cause; whatever kind of write that is, a message wasn't sent.
  if (cause === 'mailOwnerUnconfirmed') {
    return [cause, 'notDoneSend']
  }
  const saysNotDone =
    (write === 'read-history' && AGENT_SESSION_HISTORY_UNREAD_CAUSES.has(cause)) ||
    (cause === 'questionChanged' && write === 'answer') ||
    (cause === 'cancelNotSaved' && write === 'stop') ||
    (cause === 'goalsDisabled' && write === 'goal')
  return saysNotDone ? [cause] : [cause, NOT_DONE[write]]
}

function promptAnswerRefusalParts(
  failure: AgentSessionWriteRefusal,
  write: AgentSessionWriteKind
): AgentSessionWriteNoticePart[] | undefined {
  if (failure.code !== 'agent_session_operation_invalid') {
    return undefined
  }
  if (failure.details?.answerProblem) {
    return [{ answerProblem: failure.details.answerProblem }, NOT_DONE[write]]
  }
  // Older hosts reused optionRejected for prompt answers; never blame a setting on an answer write.
  if (failure.details?.reason === 'optionRejected' && write === 'answer') {
    return causeParts('promptAnswerInvalid', write)
  }
  return undefined
}

const isMessageSend = (write: AgentSessionWriteKind): boolean =>
  write === 'send' || write === 'composer-send'

/** A message that could not start its agent: the too-old CLI or the launch argument at fault. */
function startProblemParts(
  failure: AgentSessionWriteRefusal,
  write: AgentSessionWriteKind,
  context: AgentSessionFailureWordsContext
): AgentSessionWriteNoticePart[] | undefined {
  if (!isMessageSend(write)) {
    return undefined
  }
  if (agentSessionRefusalNamesTooOldCli(failure)) {
    return [
      NOT_DONE[write],
      { failure: { kind: 'startFailed', refusal: failure }, surface: 'rejection', context }
    ]
  }
  const argumentProblem =
    failure.code === 'agent_session_operation_invalid'
      ? failure.details?.argumentProblem
      : undefined
  return argumentProblem
    ? [
        NOT_DONE[write],
        {
          failure: { kind: 'startFailed', argumentProblem },
          surface: 'rejection',
          context: { ...context, agentName: argumentProblem.agent }
        }
      ]
    : undefined
}

function expiredAttachmentParts(
  failure: AgentSessionWriteRefusal,
  write: AgentSessionWriteKind
): AgentSessionWriteNoticePart[] | undefined {
  const expired =
    failure.code === 'agent_session_operation_invalid'
      ? failure.details?.expiredAttachments
      : undefined
  const names = expired ? agentSessionExpiredAttachmentNames(expired) : []
  return expired && names.length > 0
    ? [
        { expiredAttachmentNames: names },
        NOT_DONE[write],
        expired.length > 1 ? 'reattachFiles' : 'reattachFile'
      ]
    : undefined
}

function pickUnavailableParts(
  failure: AgentSessionWriteRefusal,
  write: AgentSessionWriteKind,
  context: AgentSessionFailureWordsContext
): AgentSessionWriteNoticePart[] | undefined {
  const pickUnavailable = agentSessionPickUnavailablePart(failure, context)
  return pickUnavailable && [pickUnavailable, NOT_DONE[write]]
}

function commandWhileWorkingParts(
  failure: AgentSessionWriteRefusal,
  write: AgentSessionWriteKind
): AgentSessionWriteNoticePart[] | undefined {
  return failure.code === 'agent_session_operation_invalid'
    ? COMMAND_WHILE_WORKING[write]?.[failure.details?.reason ?? '']
    : undefined
}

/** A reason that is a failure with a sentence of its own; only some writes say it. */
function failureFactParts(
  fact: AgentSessionFailureKind,
  failure: AgentSessionWriteRefusal,
  write: AgentSessionWriteKind,
  context: AgentSessionFailureWordsContext
): AgentSessionWriteNoticePart[] | undefined {
  if (write === 'answer' && fact === 'providerExited') {
    // Name the ended agent and unsent answer, then give the next step.
    return [{ failure: { kind: fact }, surface: 'answer', context }]
  }
  if (write === 'command' && fact === 'usageLimitReached') {
    return [{ failure: { kind: fact }, surface: 'rejection', context }]
  }
  if (write === 'option' && fact === 'autoPermissionUnavailable') {
    const agentContext = agentSessionRefusalAgentContext(failure, context)
    return [{ failure: { kind: fact }, surface: 'rejection', context: agentContext }]
  }
  if (!isMessageSend(write)) {
    return undefined
  }
  const details = failure.code === 'agent_session_operation_invalid' ? failure.details : undefined
  const account = fact === 'notSignedIn' ? details?.account : undefined
  const wslOffline = details?.wslOffline
  return [
    NOT_DONE[write],
    {
      failure: { kind: fact, ...(account && { account }), ...(wslOffline && { wslOffline }) },
      surface: 'rejection',
      context
    }
  ]
}

/** What the reason's own entry in the word list says for this write. */
function listedReasonParts(
  failure: AgentSessionWriteRefusal & AgentSessionRefusalHolder,
  write: AgentSessionWriteKind,
  context: AgentSessionFailureWordsContext
): AgentSessionWriteNoticePart[] | undefined {
  const words = agentSessionRefusalReasonWords(failure)
  if (!words || 'words' in words) {
    return undefined
  }
  // A Retry beside the words is the step for a reason whose action is to retry.
  const retryIsTheStep = context.retryControl && words.action === 'retry'
  if ('writes' in words) {
    if (!words.writes.includes(write)) {
      return undefined
    }
    const agentContext = agentSessionRefusalAgentContext(failure, context)
    const said = { failure: { kind: words.fact }, surface: 'row', context: agentContext } as const
    return retryIsTheStep ? [said] : [said, words.step]
  }
  if ('fact' in words) {
    return failureFactParts(words.fact, failure, write, context)
  }
  const { cause, step } = write === 'read-history' && words.history ? words.history : words
  const said = causeParts(cause, write)
  return step && !retryIsTheStep ? [...said, step] : said
}

/** The notice a named reason has of its own, the most specific first; undefined leaves the code's words. */
function reasonParts(
  failure: AgentSessionWriteRefusal & AgentSessionRefusalHolder,
  write: AgentSessionWriteKind,
  context: AgentSessionFailureWordsContext
): AgentSessionWriteNoticePart[] | undefined {
  return (
    startProblemParts(failure, write, context) ??
    expiredAttachmentParts(failure, write) ??
    promptAnswerRefusalParts(failure, write) ??
    pickUnavailableParts(failure, write, context) ??
    commandWhileWorkingParts(failure, write) ??
    listedReasonParts(failure, write, context)
  )
}

/** Cause for a failed start already showing Retry; empty without a reason carrying its own wording.
 *  A failed start's refusal keeps the holder it named, which tells a chat from a terminal. */
export function agentSessionRefusalCauseParts(
  failure: AgentSessionWriteFailure & AgentSessionRefusalHolder,
  context: Pick<AgentSessionFailureWordsContext, 'agentName' | 'hostName'> = {}
): AgentSessionWriteNoticePart[] {
  const parts =
    failure.kind === 'refused'
      ? reasonParts(failure, 'send', { ...context, retryControl: true })
      : undefined
  return parts?.filter((part) => part !== 'notDoneSend') ?? []
}

/** A refused start worded for a toast or a run's card, which is retried by asking again: the refusal's
 *  cause when it names one, else that the agent couldn't start. */
export function agentSessionStartRefusalParts(
  failure: AgentSessionWriteRefusal,
  context: Pick<AgentSessionFailureWordsContext, 'agentName' | 'hostName'> = {}
): AgentSessionWriteNoticePart[] {
  const cause = agentSessionRefusalCauseParts(failure, context)
  return cause.length > 0
    ? cause
    : [
        {
          failure: { kind: 'startFailed', refusal: failure },
          surface: 'rejection',
          context: { ...context, retryControl: true }
        }
      ]
}

/** retryControl replaces retry/send-again advice only; preserve any other next step. */
export function agentSessionWriteNoticeParts(
  failure: AgentSessionWriteFailure,
  write: AgentSessionWriteKind,
  context: AgentSessionFailureWordsContext = {}
): AgentSessionWriteNoticePart[] {
  const notDone = NOT_DONE[write]
  if (failure.kind === 'failed') {
    return agentSessionWriteNotDoneParts(write)
  }
  if (failure.kind === 'unconfirmed') {
    return ['outcomeUnknown']
  }
  const byReason = reasonParts(failure, write, context)
  if (byReason) {
    return byReason
  }
  switch (failure.code) {
    // The status row holds the restart cause; this code cannot distinguish retryable cases from those needing a new chat.
    case 'agent_session_owner_restart_failed':
      return ['restartFailed', notDone]
    // Owner refusals precede recording the operation ID, so phone resends may succeed.
    case 'agent_session_checkpoint_stale':
    case 'agent_session_conflict':
    case 'agent_session_ownership_unknown':
    case 'execution_owner_reconciling':
      return agentSessionWriteNotDoneParts(write)
    // Only old hosts cap operation rows; updating fixes this, while immediate retries remain refused.
    case 'agent_session_operation_capacity':
      return [notDone, 'capacity']
    // Same-id phone resends stay refused; these codes span unnamed causes, so neither cause nor next step is safe to guess.
    case 'agent_session_operation_conflict':
    case 'agent_session_operation_expired':
    case 'agent_session_operation_invalid':
    case 'agent_session_identity_required':
      return [notDone]
    case 'agent_session_operation_unknown':
      return ['outcomeUnknown']
    // A Stop names the prompt it was pressed under, so it can be refused this way too.
    case 'agent_session_item_revision_stale':
    case 'agent_session_already_resolved':
      return causeParts('questionChanged', write)
    // A host that names no reason raised it for damage and for an open that can clear alike.
    case 'agent_session_journal_unreadable':
      return causeParts('historyUnreadable', write)
    case 'structured_agent_session_unsupported':
      return ['unsupported']
  }
  // A newer host can send a code this client has never heard of.
  return [notDone]
}

/** A message over the host's size bound, caught before it is sent: what to do instead of resending. */
export const AGENT_SESSION_MESSAGE_TOO_LARGE_PARTS = [
  'notDoneSend',
  'messageTooLarge',
  'shortenMessage'
] as const satisfies readonly AgentSessionWriteNoticePart[]

export const agentSessionWriteNoticeEnglish = (
  parts: readonly AgentSessionWriteNoticePart[]
): string => agentSessionWriteNoticeSentences(parts).join(' ')

/** Each part's words, in the caller's language where it passes its own. */
export const agentSessionWriteNoticeSentences = (
  parts: readonly AgentSessionWriteNoticePart[],
  sayPart: (part: AgentSessionWriteNoticeSentence) => string = (part) =>
    AGENT_SESSION_WRITE_NOTICE_COPY[part],
  sayFailure?: AgentSessionFailureSay
): string[] =>
  parts.map((part) =>
    typeof part === 'string'
      ? sayPart(part)
      : 'text' in part
        ? part.text
        : 'expiredAttachmentNames' in part
          ? expiredAttachmentsSentence(part.expiredAttachmentNames, sayFailure)
          : 'answerProblem' in part
            ? promptAnswerProblemSentence(part.answerProblem, sayFailure)
            : agentSessionFailureSentence(part.failure, part.surface, part.context, sayFailure)
  )

/** Word history-read refusals by code/details; unknown codes say only that history did not load. */
export function agentSessionReadHistoryRefusalParts(
  code: string,
  details?: unknown,
  context: AgentSessionFailureWordsContext = {}
): AgentSessionWriteNoticePart[] {
  const failure = parseAgentSessionWriteFailure({ kind: 'refused', code, details })
  return failure
    ? agentSessionWriteNoticeParts(failure, 'read-history', context)
    : agentSessionWriteNotDoneParts('read-history')
}
