import {
  agentSessionFailureFact,
  isSubmissionRejectionFact,
  type AgentSessionFailureFact,
  type AgentSessionFailureKind,
  type SubmissionRejectionFact,
  type SubmissionRejectionKind
} from './agent-session-failure'
import { agentSessionSetupFor } from '../lifecycle/launch/agent-session-setup-commands'
import type { AgentSessionConversationCommand } from '../conversation-context/agent-session-conversation-command'
import { cliMissingSentence, notSignedInSentence } from './agent-session-availability-sentences'
import {
  agentCliInstallationFailureWords,
  sayAgentSessionFailureEnglish,
  type AgentSessionFailureCopyId,
  type AgentSessionFailureSay
} from './agent-session-failure-copy'
import { AGENT_SESSION_GOAL_CONTROL_COPY } from '../view/agent-session-goal-control-copy'
import { START_REFUSAL_RESUMABLE } from './agent-session-start-refusal-resumable'
import { providerRetryWords, withRetryCause } from './agent-session-provider-retry-words'
import * as usage from './agent-session-usage-limit-words'
import { commandRefusedByReason } from './agent-session-command-refusal-words'
import { agent, attachmentProblemSentence } from './agent-session-attachment-failure-words'
import { joinSentences } from '../../text/sentence-joining'
import { modelUnavailableSentence } from './agent-session-model-failure-words'
import { quotingPersonDetail } from './agent-session-failure-quoted-detail'
import { requestTimeoutSeconds } from './agent-session-request-timeout'
import { namingAgent, SETUP_REFUSAL_SENTENCES } from './agent-session-setup-refusal-words'
import { HOST_STOP_SENTENCES } from './agent-session-host-stop-words'
import { wslOfflineSentence } from './agent-session-wsl-offline'
import { mcpServerFailureLead } from './agent-session-mcp-server-failure'
import { startProblemSentences } from './agent-session-start-problem-words'
import * as dispatch from '../requests/structured-agent-session-dispatch-rejection'

// Build legacy text/reason/error and newer typed facts together. Quote provider text only when authored for a person; shared sentence pieces let desktop translate the same fact.

declare const failureSentence: unique symbol

/** Only agentSessionFailureWords constructs these, preventing competing wording beside a fact. */
export type AgentSessionFailureSentence = string & { readonly [failureSentence]: true }

export type AgentSessionFailureRowWords = {
  text: AgentSessionFailureSentence
  failure: AgentSessionFailureFact
}

/** Legacy sentence/hidden marker and the newer fact, written together by the host. */
export type AgentJournalDispatchRejection = {
  reason: AgentSessionFailureSentence
  rejection: SubmissionRejectionFact
}

/** row describes the chat; rejection describes a rejected message; answer describes a refused approval/question answer. */
export type AgentSessionFailureSurface = 'row' | 'rejection' | 'answer'

export const ANTIGRAVITY_RESTART = {
  signInChanged:
    'The sign-in setting changed, so this chat continues in a new Antigravity conversation.',
  models:
    "Antigravity's available models didn't match this chat's previous conversation, so it continues in a new one.",
  unreadable:
    "Orca couldn't read its saved record of this Antigravity conversation, so this chat continues in a new one.",
  unknown: 'This chat continues in a new Antigravity conversation.'
} as const

/** `firstScreen`: a new bot's setup screen, a short line over its own Try again. */
export type AgentSessionFailureView = 'chat' | 'group' | 'firstScreen'

export type AgentSessionFailureWordsContext = {
  antigravityRestart?: keyof typeof ANTIGRAVITY_RESTART
  /** The chat's agent, when the writer knows it. */
  agentName?: string
  /** `agentName` was chosen by a person, so it may match a built-in agent it isn't. */
  customAgent?: boolean
  stopNotice?: 'pauseUnconfirmed' | 'stopUnconfirmed' | 'workloadUnconfirmed'
  /** Names the legacy queue-full marker; without it a full queue is worded as a sentence. */
  provider?: 'claude' | 'codex'
  /** Retry the failed start's conversation command instead of sending a message. */
  command?: AgentSessionConversationCommand
  /** Omit retry advice when the surface already retries or offers its own Retry control. */
  retryControl?: boolean
  /** A direct create has no submitted message to send again. */
  messageSubmitted?: boolean
  /** The chat runs on this WSL distro's host; desktop-only, since the host can't name itself so. */
  wslDistro?: string
  /** The view saying this, when what helps differs: a group room has no /clear. The host leaves it out. */
  view?: AgentSessionFailureView
  /** Where the chat runs as this reader names it ("this computer", a server's name); desktop-only. */
  hostName?: string
  /** How this reader says a usage limit's reset; without it the words name no time. */
  usageLimitReset?: usage.AgentSessionUsageLimitResetWords
}

export type Sentence = (
  context: AgentSessionFailureWordsContext,
  fact: AgentSessionFailureFact,
  surface: AgentSessionFailureSurface,
  say: AgentSessionFailureSay
) => string

function quotingForAgent(
  lead: AgentSessionFailureCopyId,
  quotedLead: AgentSessionFailureCopyId
): Sentence {
  return (context, fact, _surface, say) =>
    quotingPersonDetail(say, lead, quotedLead, fact.detail, agent(say, context))
}

/** The next step after a start or restart that failed: the command, or the message, again. */
function startRetry(
  say: AgentSessionFailureSay,
  { command, retryControl, messageSubmitted }: AgentSessionFailureWordsContext,
  sendAgain: 'sendToTryAgain' | 'sendAgainToTryOnceMore' = 'sendToTryAgain'
): string[] {
  if (retryControl) {
    return []
  }
  return [
    command
      ? say('runCommandAgain', { command })
      : say(messageSubmitted === false ? 'sendToTryAgain' : sendAgain)
  ]
}

function couldNot(verb: 'couldNotStart' | 'couldNotRestart'): Sentence {
  return (context, fact, _surface, say) => {
    const installation = agentCliInstallationFailureWords(fact.refusal, say, context.hostName)
    if (installation) {
      return installation
    }
    const failed = say(verb, agent(say, context))
    if (fact.argumentProblem) {
      const problemCopy = {
        unsupportedOption: 'argumentsUnsupportedOption',
        missingValue: 'argumentsMissingValue',
        multipleValues: 'argumentsMultipleValues',
        positionalPrompt: 'argumentsPositionalPrompt'
      } as const
      return joinSentences([
        failed,
        say(problemCopy[fact.argumentProblem.problem], { option: fact.argumentProblem.option }),
        say('editSavedArguments'),
        ...startRetry(say, context)
      ])
    }
    if (fact.requestTimeout) {
      return joinSentences([
        say('startTimedOut', {
          ...agent(say, context),
          method: fact.requestTimeout.method,
          seconds: requestTimeoutSeconds(fact.requestTimeout)
        }),
        ...startRetry(say, context),
        // No cause named: MCP startup, the network or config can stall a start too.
        say('startTimedOutKeepsHappening')
      ])
    }
    // Only a terminal agent an older build recorded holds a claim; quitting it frees the chat.
    if (fact.refusal?.details?.reason === 'claimConflicted') {
      return joinSentences([failed, say('terminalAgentHoldsChat'), say('quitTerminalAgent')])
    }
    // The previous process may still run, so nothing started: that, never that it exited.
    if (fact.refusal?.details?.reason === 'previousExitUnverifiable') {
      return joinSentences([
        say('previousExitUnverifiable', agent(say, context)),
        ...startRetry(say, context, 'sendAgainToTryOnceMore')
      ])
    }
    if (fact.startProblem?.reason === 'modelProviderMissing') {
      return say('startModelProviderMissing', agent(say, context))
    }
    const code = fact.refusal?.code
    return joinSentences(
      code && !START_REFUSAL_RESUMABLE[code]
        ? [failed, say('startNewChat')]
        : [
            ...mcpServerFailureLead(fact, say, failed),
            ...startProblemSentences(
              fact,
              say,
              agent(say, context),
              startRetry(say, context),
              !context.retryControl && !context.command && context.messageSubmitted !== false
            )
          ]
    )
  }
}

/** Claude Code names why it could not compact with a code word, which stays under Details. */
const CLAUDE_COMPACTION_REASONS = new Map<string, AgentSessionFailureCopyId>([
  ['exhausted', 'compactionNotEnoughFreed'],
  ['too_few_groups', 'compactionTooFewMessages'],
  ['media_unstrippable', 'compactionMediaTooLarge'],
  ['aborted', 'compactionFailed'],
  ['error', 'compactionFailed']
])

export function isClaudeCompactionReason(text: string): boolean {
  return CLAUDE_COMPACTION_REASONS.has(text)
}

const quoteStopRefusal = quotingForAgent('stopRefused', 'stopRefusedQuoted')
const quoteRetry = quotingForAgent('providerRetrying', 'providerRetryingQuoted')

const FAILURE_SENTENCES = {
  ...SETUP_REFUSAL_SENTENCES,
  providerStartFailed: (context, _fact, _surface, say) =>
    context.view === 'firstScreen'
      ? say('providerStoppedWhileStarting', agent(say, context))
      : joinSentences([
          say('providerStartFailed', agent(say, context)),
          ...startRetry(say, context)
        ]),
  savedConversationMissing: (context, _fact, _surface, say) =>
    joinSentences([say('savedConversationMissing', agent(say, context)), say('startNewChat')]),
  claudeBackgroundSessionOwned: (context, _fact, _surface, say) =>
    joinSentences([say('claudeBackgroundSessionOwned'), ...startRetry(say, context)]),
  startFailed: couldNot('couldNotStart'),
  notSignedIn: (context, fact, surface, say) => notSignedInSentence(context, fact, say, surface),
  antigravityAuthUnreachable: (context, _fact, _surface, say) =>
    joinSentences([say('antigravityAuthUnreachable'), ...startRetry(say, context)]),
  cliMissing: (context, _fact, _surface, say) => cliMissingSentence(context, say),
  historyTooLarge: (_context, _fact, _surface, say) =>
    joinSentences([say('historyTooLarge'), say('startNewChat')]),
  // A Command that failed names the program it ran and what it said.
  agentCommandNotRunnable: (context, fact, surface, say) =>
    quotingForAgent(
      context.view === 'firstScreen' ? 'agentCommandNeedsProgram' : 'agentCommandNotRunnable',
      'agentCommandFailed'
    )(context, fact, surface, say),
  launchPreparationFailed: (context, { wslOffline }, _surface, say) =>
    wslOfflineSentence(wslOffline, say) ??
    joinSentences([
      say('launchPreparationFailed', agent(say, context)),
      ...startRetry(say, context)
    ]),
  managedAccountUnsupported: (context, _fact, _surface, say) =>
    joinSentences([
      say('managedAccountUnsupported'),
      context.retryControl || context.messageSubmitted === false
        ? say('chooseClaudeAccount')
        : context.command
          ? say('chooseClaudeAccountThenRunCommand', { command: context.command })
          : say('chooseClaudeAccountThenSend')
    ]),
  providerExited: (context, _fact, surface, say) =>
    say(
      surface === 'row'
        ? 'providerExitedRow'
        : surface === 'answer'
          ? 'providerExitedAnswer'
          : 'providerExitedRejection',
      agent(say, context)
    ),
  restartFailed: couldNot('couldNotRestart'),
  modelUnavailable: modelUnavailableSentence,
  modelNotSelected: (context, _fact, _surface, say) => say('modelNotSelected', agent(say, context)),
  providerUnavailable: namingAgent('providerUnavailable'),
  providerSafetyStopped: (context, _fact, _surface, say) =>
    say(
      context.view === 'chat'
        ? 'providerSafetyStoppedInChat'
        : context.view === 'group'
          ? 'providerSafetyStoppedInGroup'
          : 'providerSafetyStopped',
      agent(say, context)
    ),
  providerResponseFailed: quotingForAgent('providerResponseFailed', 'providerResponseFailedQuoted'),
  permissionCheckUnavailable: namingAgent('permissionCheckUnavailable'),
  contextFull: (_context, fact, _surface, say) =>
    // Only Claude Code reports `exhausted`, so only its sentence may name CLAUDE.md.
    fact.detail?.text === 'exhausted'
      ? say('contextFullNotFreed')
      : joinSentences([say('contextFull'), say('startNewChat')]),
  providerRejected: quotingForAgent('providerRejected', 'providerRejectedQuoted'),
  pluginInputRequired: (context, fact, _surface, say) =>
    say('pluginInputRequired', {
      ...agent(say, context),
      plugin: fact.detail?.text ?? 'unnamed'
    }),
  attachmentInvalid: (context, fact, _surface, say) =>
    fact.attachment
      ? attachmentProblemSentence(say, context, fact.attachment)
      : say('attachmentInvalid'),
  attachmentUnreadable: (_context, _fact, _surface, say) => say('attachmentUnreadable'),
  emptyMessage: (_context, _fact, _surface, say) => say('emptyMessage'),
  commandUnavailable: namingAgent('commandUnavailable'),
  queueFull: (_context, _fact, _surface, say) => say('queueFull'),
  writeFailed: (_context, _fact, _surface, say) => say('writeFailed'),
  cancelled: (_context, _fact, _surface, say) => say('cancelled'),
  chatClosed: (_context, _fact, _surface, say) => say('chatClosed'),
  unconfirmed: (_context, _fact, _surface, say) => say('unconfirmed'),
  hostRestarted: (_context, _fact, _surface, say) => say('hostRestarted'),
  notDelivered: ({ retryControl }, _fact, _surface, say) =>
    say(retryControl ? 'notDelivered' : 'notDeliveredSendAgain'),
  commandRefused: (context, fact, _surface, say) =>
    commandRefusedByReason(say, context, fact) ??
    say(context.retryControl ? 'commandRefused' : 'commandRefusedTryAgain'),
  compactionFailed: (_context, fact, _surface, say) => {
    const reason = fact.detail && CLAUDE_COMPACTION_REASONS.get(fact.detail.text)
    return reason
      ? say(reason)
      : quotingPersonDetail(say, 'compactionFailed', 'compactionFailedQuoted', fact.detail)
  },
  compactionUnconfirmed: (_context, _fact, _surface, say) => say('compactionUnconfirmed'),
  cancelUnconfirmed: ({ stopNotice }, _fact, _surface, say) =>
    stopNotice ? AGENT_SESSION_GOAL_CONTROL_COPY[stopNotice] : say('cancelUnconfirmed'),
  // The agent was reached and declined, so the sentence says that, not that the Stop was lost.
  stopRefused: (context, fact, surface, say) =>
    fact.detail?.audience === 'person'
      ? quoteStopRefusal(context, fact, surface, say)
      : say('noTurnToStop', agent(say, context)),
  // Mid-sentence, so an unnamed agent is not capitalized.
  stopFailed: ({ agentName }, _fact, _surface, say) =>
    agentName ? say('couldNotStop', { agent: agentName }) : say('couldNotStopTheAgent'),
  backgroundTaskNotStopped: (_context, fact, _surface, say) =>
    say(fact.backgroundStop === 'task' ? 'backgroundTaskNotStopped' : 'backgroundTasksNotStopped'),
  answerUnconfirmed: (_context, _fact, _surface, say) => say('answerUnconfirmed'),
  ...HOST_STOP_SENTENCES,
  // A provider that says how its retry is going, for a person, is quoted: that is the progress.
  providerRetrying: (context, fact, surface, say) =>
    fact.detail?.audience === 'person'
      ? withRetryCause(quoteRetry(context, fact, surface, say), fact.retry?.cause)
      : providerRetryWords(say, agent(say, context), fact.retry),
  usageLimitReached: (context, { usageLimit }, _surface, say) =>
    usage.usageLimitWords(say, agent(say, context), usageLimit, {
      resetWords: context.usageLimitReset
    }),
  previousExitUnverifiable: namingAgent('previousExitUnverifiable'),
  sessionNotRestored: namingAgent('sessionNotRestored'),
  sessionRestoredWithHistory: namingAgent('sessionRestoredWithHistory'),
  sessionBackendChanged: (context) => ANTIGRAVITY_RESTART[context.antigravityRestart ?? 'unknown'],
  sessionReplacedForMcpServers: (_context, _fact, _surface, say) =>
    say('sessionReplacedForMcpServers')
} satisfies Record<AgentSessionFailureKind, Sentence>

/** The sentence a person reads for this fact on this surface; never a marker. */
export function agentSessionFailureSentence(
  fact: AgentSessionFailureFact,
  surface: AgentSessionFailureSurface,
  context: AgentSessionFailureWordsContext = {},
  /** Desktop and phone pass their translations; the host keeps English. */
  say: AgentSessionFailureSay = sayAgentSessionFailureEnglish
): string {
  const sentence: Sentence = FAILURE_SENTENCES[fact.kind]
  const words = context.view === 'firstScreen' ? { ...context, retryControl: true } : context
  return sentence(words, fact, surface, say)
}

/** Preserve markers released clients hide. A write failure keeps the bare marker; its error stays in the log. */
const LEGACY_REJECTION_MARKERS: Partial<
  Record<SubmissionRejectionKind, (context: AgentSessionFailureWordsContext) => string | undefined>
> = {
  cancelled: () => dispatch.DISPATCH_REJECTED_CANCELLED,
  writeFailed: () => dispatch.DISPATCH_REJECTED_WRITE_FAILED,
  queueFull: ({ provider }) =>
    provider === 'codex'
      ? dispatch.DISPATCH_REJECTED_CODEX_QUEUE_FULL
      : provider === 'claude'
        ? dispatch.DISPATCH_REJECTED_QUEUE_FULL
        : undefined
}

function withNotSignedInAgent(
  fact: AgentSessionFailureFact,
  context: AgentSessionFailureWordsContext
): AgentSessionFailureFact {
  if (fact.kind !== 'notSignedIn' || fact.agent || context.customAgent) {
    return fact
  }
  const failingAgent =
    agentSessionSetupFor(context.agentName ?? context.provider)?.agent ??
    context.provider ??
    context.agentName
  return failingAgent ? agentSessionFailureFact(fact.kind, { ...fact, agent: failingAgent }) : fact
}

/** The words a status row reporting this fact records. */
export function agentSessionFailureWords(
  fact: AgentSessionFailureFact,
  context: AgentSessionFailureWordsContext & { surface: 'row' }
): AgentSessionFailureRowWords
/** The words a message rejected for this fact records. */
export function agentSessionFailureWords(
  fact: SubmissionRejectionFact,
  context: AgentSessionFailureWordsContext & { surface: 'rejection' }
): AgentJournalDispatchRejection
export function agentSessionFailureWords(
  fact: AgentSessionFailureFact,
  context: AgentSessionFailureWordsContext & { surface: AgentSessionFailureSurface }
): AgentSessionFailureRowWords | AgentJournalDispatchRejection {
  const stamped = withNotSignedInAgent(fact, context)
  if (context.surface === 'row') {
    return {
      text: branded(agentSessionFailureSentence(stamped, 'row', context)),
      failure: stamped
    }
  }
  // The rejection overload admits only these; a caller that got past the types is Orca's bug.
  if (!isSubmissionRejectionFact(stamped)) {
    throw new Error(`agent session failure kind ${stamped.kind} cannot reject a message`)
  }
  const words =
    LEGACY_REJECTION_MARKERS[stamped.kind]?.(context) ??
    agentSessionFailureSentence(stamped, 'rejection', context)
  return { reason: branded(words), rejection: stamped }
}

function branded(words: string): AgentSessionFailureSentence {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only `agentSessionFailureWords` calls this, with words from the table or a legacy marker for its fact.
  return words as AgentSessionFailureSentence
}
