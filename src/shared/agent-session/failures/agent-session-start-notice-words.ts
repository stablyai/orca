// The short card for an agent that didn't start. Hosts keep recording the longer sentence, which released
// apps match and show; a reader that knows the host's name and the message's fate says this instead.
import { joinSentences } from '../../text/sentence-joining'
import { agent } from './agent-session-attachment-failure-words'
import type { AgentSessionFailureFact } from './agent-session-failure'
import {
  agentCliInstallationFailureWords,
  type AgentSessionFailureSay
} from './agent-session-failure-copy'
import {
  agentSessionFailureSentence,
  type AgentSessionFailureWordsContext
} from './agent-session-failure-words'
import type { AgentSessionStartProblem } from './agent-session-start-problem'
import { agentSessionFailureDetails } from './agent-session-start-problem-words'
import { START_REFUSAL_RESUMABLE } from './agent-session-start-refusal-resumable'

export const AGENT_SESSION_START_NOTICE_COPY = {
  notSent: "Your message wasn't sent.",
  sendItAgain: 'Send it again.',
  tookTooLong: 'It took too long.',
  tookTooLongNotSent: "It took too long, so your message wasn't sent.",
  // Unused until the card has a Retry button.
  mayStillBeClosing: '{{agent}} may still be closing. Wait a moment, then retry.',
  closeOtherCodexChats: 'Close your other Codex chats, wait two minutes, then retry.',
  programMissing: 'A program it needs is missing on {{host}}.',
  notAllowed: "Check Orca's permissions on {{host}}.",
  storageFull: 'Free up storage on {{host}}.',
  folderNotPrivate: "Other users can open Orca's data folder on {{host}}.",
  // Unused until the restart notices are joined.
  couldNotContinue: "{{agent}} couldn't continue after the restart."
} as const

export type AgentSessionStartNoticeCopyId = keyof typeof AGENT_SESSION_START_NOTICE_COPY

export type AgentSessionStartNoticeSay = (
  id: AgentSessionStartNoticeCopyId,
  values?: { agent?: string; host?: string }
) => string

type AgentSessionStartNoticeContext = {
  agentName?: string
  /** Where the chat runs, as this reader names it. */
  hostName: string
  /** The message this start was for is known not to have been sent, and nothing beside it sends it. */
  messageNotSent?: boolean
  /** What the host's own sentence was written for, so Details repeats that sentence whole. */
  recorded: Pick<AgentSessionFailureWordsContext, 'command' | 'messageSubmitted'>
}

const CARD_OF_PROBLEM = {
  programMissing: 'programMissing',
  notAllowed: 'notAllowed',
  storageFull: 'storageFull',
  folderNotPrivate: 'folderNotPrivate',
  noAnswer: 'tookTooLong',
  serviceRestarted: 'plainWithSentence',
  other: 'plain'
} as const satisfies Record<AgentSessionStartProblem['reason'], string>

/** The card for a failed start; undefined where its own sentence has the only step that helps.
 *  `plainWithSentence`: the recorded sentence says something the plain card leaves out. */
function startCardOf(fact: AgentSessionFailureFact, say: AgentSessionFailureSay) {
  const { kind, refusal, startProblem } = fact
  if (kind === 'hostStopped') {
    return 'tookTooLong'
  }
  if (kind === 'conversationHeldByOrcaServer') {
    return 'closeOtherCodexChats'
  }
  if (kind === 'providerStartFailed') {
    return fact.detail ? 'plainWithSentence' : 'plain'
  }
  if (kind === 'launchPreparationFailed') {
    return fact.wslOffline ? undefined : 'plainWithSentence'
  }
  if (
    (kind !== 'startFailed' && kind !== 'restartFailed') ||
    fact.argumentProblem ||
    agentCliInstallationFailureWords(refusal, say)
  ) {
    return undefined
  }
  if (fact.requestTimeout) {
    return 'tookTooLong'
  }
  const refused = refusal?.details?.reason
  if (
    fact.failedMcpServer ||
    refused === 'claimConflicted' ||
    refused === 'previousExitUnverifiable' ||
    (refusal && !START_REFUSAL_RESUMABLE[refusal.code])
  ) {
    return undefined
  }
  return CARD_OF_PROBLEM[startProblem?.reason ?? 'other']
}

/** Every way a host ends a failed start's sentence, for a message, a new chat or a command. */
const START_FAILURE_ENDINGS: readonly AgentSessionStartNoticeContext['recorded'][] = [
  {},
  { messageSubmitted: false },
  { command: 'clear' },
  { command: 'compact' }
]

/** What a host wrote `text` for, only when it is a whole sentence for this failure. */
export function recordedStartFailure(
  text: string,
  fact: AgentSessionFailureFact,
  agentNames: readonly (string | undefined)[]
): AgentSessionStartNoticeContext['recorded'] | undefined {
  return START_FAILURE_ENDINGS.find((context) =>
    // Some hosts record these words without the agent's name.
    [...agentNames, undefined].some(
      (agentName) => text === agentSessionFailureSentence(fact, 'row', { ...context, agentName })
    )
  )
}

/** The card's words and its Details, or undefined where the failure keeps its own sentence. */
export function agentSessionStartNotice(
  fact: AgentSessionFailureFact,
  { agentName, hostName, messageNotSent, recorded }: AgentSessionStartNoticeContext,
  say: AgentSessionFailureSay,
  sayNotice: AgentSessionStartNoticeSay
): { text: string; details?: string } | undefined {
  const card = startCardOf(fact, say)
  if (!card) {
    return undefined
  }
  const { command } = recorded
  const plain = card === 'plain' || card === 'plainWithSentence'
  const words = [say('couldNotStart', agent(say, { agentName }))]
  if (messageNotSent && !command && (plain || card === 'tookTooLong')) {
    words.push(sayNotice(plain ? 'notSent' : 'tookTooLongNotSent'), sayNotice('sendItAgain'))
  } else {
    if (!plain) {
      words.push(sayNotice(card, { host: hostName }))
    }
    if (command) {
      words.push(say('runCommandAgain', { command }))
      // A host stop's sentence is the same for a message and a command, so it can't name either.
    } else if (plain || (card === 'tookTooLong' && fact.kind !== 'hostStopped')) {
      words.push(say('sendToTryAgain'))
    }
  }
  const details = [
    card === 'plain'
      ? ''
      : agentSessionFailureSentence(fact, 'row', { ...recorded, agentName }, say),
    agentSessionFailureDetails(fact, say)
  ]
    .filter(Boolean)
    .join('\n')
  return { text: joinSentences(words), ...(details ? { details } : {}) }
}
