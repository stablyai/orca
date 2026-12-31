// The short card for an agent that didn't start. Hosts keep recording the longer sentence, which released
// apps match and show; a reader that knows the host's name and the message's fate says this instead.
import { joinSentences } from '../../text/sentence-joining'
import type { AgentSessionConversationCommand } from '../conversation-context/agent-session-conversation-command'
import { agent } from './agent-session-attachment-failure-words'
import type { AgentSessionFailureFact } from './agent-session-failure'
import {
  agentCliInstallationFailureWords,
  type AgentSessionFailureSay
} from './agent-session-failure-copy'
import { agentSessionFailureSentence } from './agent-session-failure-words'
import { agentSessionFailureDetails } from './agent-session-start-problem-words'
import { START_REFUSAL_RESUMABLE } from './agent-session-start-refusal-resumable'

export const AGENT_SESSION_START_NOTICE_COPY = {
  notSent: "Your message wasn't sent.",
  sendItAgain: 'Send it again.',
  tookTooLong: 'It took too long.',
  tookTooLongNotSent: "It took too long, so your message wasn't sent.",
  mayStillBeClosing: '{{agent}} may still be closing. Wait a moment, then retry.',
  closeOtherCodexChats: 'Close your other Codex chats, wait two minutes, then retry.',
  programMissing: 'A program it needs is missing on {{host}}.',
  notAllowed: "Check Orca's permissions on {{host}}.",
  storageFull: 'Free up storage on {{host}}.',
  folderNotPrivate: "Other users can open Orca's data folder on {{host}}.",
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
  command?: AgentSessionConversationCommand
}

const HOST_PROBLEMS = ['programMissing', 'notAllowed', 'storageFull', 'folderNotPrivate'] as const

function hostProblemOf({
  startProblem
}: AgentSessionFailureFact): (typeof HOST_PROBLEMS)[number] | undefined {
  return HOST_PROBLEMS.find((problem) => problem === startProblem?.reason)
}

/** The earlier agent process may still run, so nothing new was started. */
function isStillClosing({ kind, refusal }: AgentSessionFailureFact): boolean {
  return (
    kind === 'previousExitUnverifiable' || refusal?.details?.reason === 'previousExitUnverifiable'
  )
}

const SHORT_KINDS: ReadonlySet<AgentSessionFailureFact['kind']> = new Set([
  'providerStartFailed',
  'hostStopped',
  'previousExitUnverifiable',
  'conversationHeldByOrcaServer'
])

/** A failure whose own sentence names a setup step, or says only a new chat continues, keeps it. */
function keepsOwnWords(fact: AgentSessionFailureFact, say: AgentSessionFailureSay): boolean {
  const { kind, refusal } = fact
  if (kind === 'launchPreparationFailed') {
    return fact.wslOffline !== undefined
  }
  if (kind !== 'startFailed' && kind !== 'restartFailed') {
    return !SHORT_KINDS.has(kind)
  }
  if (fact.argumentProblem || agentCliInstallationFailureWords(refusal, say)) {
    return true
  }
  if (fact.requestTimeout || isStillClosing(fact)) {
    return false
  }
  return (
    fact.failedMcpServer !== undefined ||
    refusal?.details?.reason === 'claimConflicted' ||
    (refusal !== undefined && !START_REFUSAL_RESUMABLE[refusal.code])
  )
}

/** What leaves the card for Details, in the longer sentence's words; nothing where the card says it all. */
function longerWords(
  fact: AgentSessionFailureFact,
  agentName: string | undefined,
  say: AgentSessionFailureSay
): string | undefined {
  const { startProblem } = fact
  const adds =
    fact.kind === 'hostStopped' ||
    fact.kind === 'launchPreparationFailed' ||
    fact.kind === 'conversationHeldByOrcaServer' ||
    // An exit report opens with a bare code, so it needs the sentence before it.
    (fact.kind === 'providerStartFailed' && fact.detail !== undefined) ||
    fact.requestTimeout !== undefined ||
    (startProblem !== undefined && startProblem.reason !== 'other')
  // A host problem's step says how to fix it, so only the others drop their last sentence.
  const retryControl = hostProblemOf(fact) === undefined && startProblem?.reason !== 'noAnswer'
  return adds
    ? agentSessionFailureSentence(fact, 'row', { agentName, retryControl }, say)
    : undefined
}

/** What the card says under its title. */
function bodyWords(
  fact: AgentSessionFailureFact,
  { hostName, messageNotSent, command }: AgentSessionStartNoticeContext,
  named: { agent: string },
  say: AgentSessionFailureSay,
  sayNotice: AgentSessionStartNoticeSay
): string[] {
  const problem = hostProblemOf(fact)
  const problemWords = problem ? [sayNotice(problem, { host: hostName })] : []
  const tookTooLong =
    fact.kind === 'hostStopped' ||
    fact.requestTimeout !== undefined ||
    fact.startProblem?.reason === 'noAnswer'
  const tookTooLongWords = tookTooLong ? [sayNotice('tookTooLong')] : []
  if (command) {
    return [...problemWords, ...tookTooLongWords, say('runCommandAgain', { command })]
  }
  if (problem) {
    return problemWords
  }
  if (fact.kind === 'conversationHeldByOrcaServer') {
    return [sayNotice('closeOtherCodexChats')]
  }
  if (isStillClosing(fact)) {
    return [sayNotice('mayStillBeClosing', named)]
  }
  return messageNotSent
    ? [sayNotice(tookTooLong ? 'tookTooLongNotSent' : 'notSent'), sayNotice('sendItAgain')]
    : [...tookTooLongWords, say('sendToTryAgain')]
}

/** The card's words and its Details, or undefined where the failure keeps its own sentence. */
export function agentSessionStartNotice(
  fact: AgentSessionFailureFact,
  context: AgentSessionStartNoticeContext,
  say: AgentSessionFailureSay,
  sayNotice: AgentSessionStartNoticeSay
): { text: string; details?: string } | undefined {
  if (keepsOwnWords(fact, say)) {
    return undefined
  }
  const named = agent(say, context)
  const title = say(isStillClosing(fact) ? 'previousExitUnverifiable' : 'couldNotStart', named)
  const details = [longerWords(fact, context.agentName, say), agentSessionFailureDetails(fact, say)]
    .filter(Boolean)
    .join('\n')
  return {
    text: joinSentences([title, ...bodyWords(fact, context, named, say, sayNotice)]),
    ...(details ? { details } : {})
  }
}
