// The short card for an agent that didn't start. Hosts keep recording the longer sentence, which released
// apps match and show; a reader that knows the host's name and the message's fate says this instead.
import { joinSentences } from '../../text/sentence-joining'
import { agent } from './agent-session-attachment-failure-words'
import {
  readWholeAgentSessionFailureFact,
  type AgentSessionFailureFact
} from './agent-session-failure'
import {
  agentCliInstallationFailureWords,
  sayAgentSessionFailureEnglish,
  type AgentSessionFailureSay
} from './agent-session-failure-copy'
import {
  agentSessionFailureSentence,
  type AgentSessionFailureWordsContext
} from './agent-session-failure-words'
import { requestTimeoutSeconds } from './agent-session-request-timeout'
import type { AgentSessionStartProblem } from './agent-session-start-problem'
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
  exitedWhileStarting: '{{agent}} exited while starting {{status}}.',
  checkInTerminal: 'Check that {{agent}} starts in a terminal on {{host}}.',
  keepFolderPrivate: 'Let only the user who runs Orca own and open it.',
  heldByOrcaServer: "Orca's own Codex server still holds this conversation.",
  couldNotContinue: "{{agent}} couldn't continue after the restart."
} as const

export type AgentSessionStartNoticeCopyId = keyof typeof AGENT_SESSION_START_NOTICE_COPY

export type AgentSessionStartNoticeSay = (
  id: AgentSessionStartNoticeCopyId,
  values?: { agent?: string; host?: string; status?: string }
) => string

type AgentSessionStartNoticeContext = {
  agentName?: string
  /** Where the chat runs, as this reader names it. */
  hostName: string
  /** The person's message this start was for wasn't sent; `said` when a line above the card says so. */
  unsentMessage?: 'said' | 'unsaid'
  /** The command this start was for. */
  command?: AgentSessionFailureWordsContext['command']
  /** The card has a Retry button, so its words don't ask for the message again. */
  retry?: boolean
}

const CARD_OF_PROBLEM = {
  programMissing: 'programMissing',
  notAllowed: 'notAllowed',
  storageFull: 'storageFull',
  folderNotPrivate: 'folderNotPrivate',
  noAnswer: 'tookTooLong',
  serviceRestarted: 'plain',
  other: 'plain'
} as const satisfies Record<AgentSessionStartProblem['reason'], string>

/** The card for a failed start; undefined where its own sentence has the only step that helps. */
function startCardOf(fact: AgentSessionFailureFact, say: AgentSessionFailureSay) {
  const { kind, refusal, startProblem } = fact
  if (kind === 'hostStopped') {
    return 'tookTooLong'
  }
  if (kind === 'conversationHeldByOrcaServer') {
    return 'closeOtherCodexChats'
  }
  if (kind === 'providerStartFailed') {
    return 'plain'
  }
  if (kind === 'launchPreparationFailed') {
    return fact.wslOffline ? undefined : 'plain'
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

const earlierRunStillOpen = ({ kind, refusal }: AgentSessionFailureFact): boolean =>
  (kind === 'startFailed' || kind === 'restartFailed') &&
  refusal?.details?.reason === 'previousExitUnverifiable'

/** Failures sending again can get past; the rest name another step, such as updating the agent. */
export function startFailureOffersRetry(fact: AgentSessionFailureFact): boolean {
  return startCardOf(fact, sayAgentSessionFailureEnglish) !== undefined || earlierRunStillOpen(fact)
}

/** Whether this failed start's card can say "wasn't sent" itself, so no line above it has to. */
export function startNoticeSaysNotSent(
  { text, failure }: { text: string; failure?: unknown },
  agentNames: readonly (string | undefined)[]
): boolean {
  const fact = readWholeAgentSessionFailureFact(failure)
  const recorded = fact && recordedStartFailure(text, fact, agentNames)
  const card = recorded && !recorded.command && startCardOf(fact, sayAgentSessionFailureEnglish)
  return card === 'plain' || card === 'tookTooLong'
}

/** Every way a host ends a failed start's sentence, for a message, a new chat or a command. */
const START_FAILURE_ENDINGS: readonly AgentSessionFailureWordsContext[] = [
  {},
  { messageSubmitted: false },
  { command: 'clear' },
  { command: 'compact' }
]

const START_FAILURE_KINDS: ReadonlySet<AgentSessionFailureFact['kind']> = new Set([
  'hostStopped',
  'conversationHeldByOrcaServer',
  'providerStartFailed',
  'launchPreparationFailed',
  'startFailed',
  'restartFailed'
])

/** What a host wrote `text` for, only when it is a whole sentence for this failure. */
export function recordedStartFailure(
  text: string,
  fact: AgentSessionFailureFact,
  agentNames: readonly (string | undefined)[]
): AgentSessionFailureWordsContext | undefined {
  if (!START_FAILURE_KINDS.has(fact.kind)) {
    return undefined
  }
  return START_FAILURE_ENDINGS.find((context) =>
    // Some hosts record these words without the agent's name.
    [...agentNames, undefined].some(
      (agentName) => text === agentSessionFailureSentence(fact, 'row', { ...context, agentName })
    )
  )
}

// How a host opens the detail of a start whose agent it saw exit.
const EXIT_STATUS = /^\((?:code|signal|no exit status)\b[^\n]*\)(?=\n|$)/

/** What went wrong beyond the card's words, never the host's sentence: that repeats the advice. */
function startFactDetails(
  fact: AgentSessionFailureFact,
  { agentName, hostName }: Pick<AgentSessionStartNoticeContext, 'agentName' | 'hostName'>,
  say: AgentSessionFailureSay,
  sayNotice: AgentSessionStartNoticeSay
): string {
  const named = agent(say, { agentName })
  const detail = agentSessionFailureDetails(fact, say) ?? ''
  const withDetail = (...words: string[]) =>
    [joinSentences(words), detail].filter(Boolean).join('\n')
  if (fact.kind === 'hostStopped') {
    return withDetail(say('hostStopped', named))
  }
  if (fact.kind === 'conversationHeldByOrcaServer') {
    return withDetail(sayNotice('heldByOrcaServer'))
  }
  if (fact.kind === 'launchPreparationFailed') {
    return withDetail(say('launchPreparationFailed', named))
  }
  if (fact.requestTimeout) {
    return withDetail(
      say('startTimedOut', {
        ...named,
        method: fact.requestTimeout.method,
        seconds: requestTimeoutSeconds(fact.requestTimeout)
      }),
      say('startTimedOutKeepsHappening')
    )
  }
  switch (fact.startProblem?.reason) {
    case 'programMissing':
      return withDetail(sayNotice('checkInTerminal', { ...named, host: hostName }))
    case 'notAllowed':
      return withDetail(say('startNotAllowed'))
    case 'folderNotPrivate':
      return withDetail(
        say('startFolderNotPrivate', { folder: fact.startProblem.folder }),
        sayNotice('keepFolderPrivate')
      )
    case 'noAnswer':
      return withDetail(say('startTimedOutKeepsHappening'))
    case 'serviceRestarted':
      return withDetail(say('startServiceRestarted'))
    case 'storageFull':
    case 'other':
    case undefined:
      return detail.replace(EXIT_STATUS, (status) =>
        sayNotice('exitedWhileStarting', { ...named, status })
      )
  }
}

/** The card's words and its Details, or undefined where the failure keeps its own sentence. */
export function agentSessionStartNotice(
  fact: AgentSessionFailureFact,
  context: AgentSessionStartNoticeContext,
  say: AgentSessionFailureSay,
  sayNotice: AgentSessionStartNoticeSay
): { text: string; details?: string } | undefined {
  const { agentName, hostName, unsentMessage, command, retry } = context
  if (retry && earlierRunStillOpen(fact)) {
    const named = agent(say, { agentName })
    return {
      text: joinSentences([
        say('previousExitUnverifiable', named),
        sayNotice('mayStillBeClosing', named)
      ])
    }
  }
  const card = startCardOf(fact, say)
  if (!card) {
    return undefined
  }
  const plain = card === 'plain'
  const words = [say('couldNotStart', agent(say, { agentName }))]
  if (unsentMessage === 'unsaid' && !command && (plain || card === 'tookTooLong')) {
    words.push(sayNotice(plain ? 'notSent' : 'tookTooLongNotSent'))
    if (!retry) {
      words.push(sayNotice('sendItAgain'))
    }
  } else {
    if (!plain) {
      words.push(sayNotice(card, { host: hostName }))
    }
    if (command) {
      words.push(say('runCommandAgain', { command }))
      // A host stop's sentence is the same for a message and a command, so alone it can't name either.
    } else if (
      !retry &&
      (plain || (card === 'tookTooLong' && (unsentMessage || fact.kind !== 'hostStopped')))
    ) {
      words.push(say('sendToTryAgain'))
    }
  }
  const details = startFactDetails(fact, context, say, sayNotice)
  return { text: joinSentences(words), ...(details ? { details } : {}) }
}

/** Whether a failed start can fold into its interrupted-turn stop card without losing setup advice. */
export function isJoinableStartFailureFact(fact: AgentSessionFailureFact): boolean {
  return startCardOf(fact, sayAgentSessionFailureEnglish) !== undefined
}

/** What Details hold when a failed restart start is folded into its interrupted-turn stop card. */
export function agentSessionRestartFailureDetails(
  fact: AgentSessionFailureFact | undefined,
  context: Pick<AgentSessionStartNoticeContext, 'agentName' | 'hostName'>,
  say: AgentSessionFailureSay,
  sayNotice: AgentSessionStartNoticeSay
): string {
  const lead = sayNotice('couldNotContinue', agent(say, { agentName: context.agentName }))
  if (!fact) {
    return lead
  }
  const card = startCardOf(fact, say)
  const extra =
    card === 'storageFull' || card === 'programMissing'
      ? sayNotice(card, { host: context.hostName })
      : undefined
  const detail = card
    ? startFactDetails(fact, context, say, sayNotice)
    : (agentSessionFailureDetails(fact, say) ?? '')
  return [lead, extra, detail].filter(Boolean).join('\n')
}
