import type { Translate } from '@/i18n/use-translate'
import type { AgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { commandUnavailableText } from '#shared/agent-session/failures/agent-session-command-refusal-words'
import {
  AGENT_SESSION_FAILURE_COPY,
  agentCliInstallationFailureWords,
  sayAgentSessionFailureEnglish
} from '#shared/agent-session/failures/agent-session-failure-copy'
import {
  ANTIGRAVITY_RESTART as restart,
  agentSessionFailureSentence,
  type AgentSessionFailureWordsContext
} from '#shared/agent-session/failures/agent-session-failure-words'
import { structuredAgentSessionHostPlace } from '../../pane/ownership/use-structured-agent-session-host-label'
import { agentSessionGoalControlWords } from '../../session/goals/agent-session-goal-control-words'
import { agentSessionRestartNoteText } from './agent-session-restart-note-text'
import { sayAgentSessionFailureTranslated } from '@/lib/agent-session/failure-text/agent-session-failure-words-text'
import { sayAgentSessionStartNoticeTranslated } from '@/lib/agent-session/failure-text/agent-session-start-failure-words-text'
import { agentSessionStartNotice } from '#shared/agent-session/failures/agent-session-start-notice-words'
import { agentSessionFailureDetails } from '#shared/agent-session/failures/agent-session-start-problem-words'

const REWORDABLE_FAILURE_KINDS: ReadonlySet<AgentSessionFailureFact['kind']> = new Set([
  'notSignedIn',
  'antigravityAuthUnreachable',
  'autoPermissionUnavailable',
  'savedConversationMissing',
  'claudeBackgroundSessionOwned',
  'pluginInputRequired',
  'modelUnavailable',
  'providerUnavailable',
  'providerSafetyStopped',
  'providerResponseFailed',
  'permissionCheckUnavailable',
  'contextFull',
  'hostDiskFull',
  'sessionRestoredWithHistory',
  'sessionReplacedForMcpServers'
])

/** Every way a host ends a failed start's sentence, for a message, a new chat or a command. */
const START_FAILURE_ENDINGS = [
  {},
  { messageSubmitted: false },
  { command: 'clear' },
  { command: 'compact' }
] as const satisfies readonly AgentSessionFailureWordsContext[]

const FAILURE_SURFACES = ['row', 'rejection'] as const

function antigravityRestartText(text: string, t: Translate): string {
  switch (text) {
    case restart.signInChanged:
      return t('components.native-chat.failureWords.sessionSignInChanged', restart.signInChanged)
    case restart.models:
      return t('components.native-chat.failureWords.sessionModels', restart.models)
    case restart.unreadable:
      return t('components.native-chat.failureWords.sessionUnreadable', restart.unreadable)
    case AGENT_SESSION_FAILURE_COPY.sessionBackendChanged:
    case restart.unknown:
      return t('components.native-chat.failureWords.sessionBackendChanged', restart.unknown)
    default:
      return text
  }
}

type FailureNoticeArgs = {
  text: string
  failure: AgentSessionFailureFact | undefined
  agentName?: string
  hostAgentName?: string
  view?: 'chat' | 'group'
  hostLabel: string | null
  remoteHost: boolean
  wslDistro?: string | null
  /** The row's message is shown above it as not sent. */
  messageNotSent?: boolean
  t: Translate
}

/** A failure row's words, and what its Details hold. */
export function nativeChatFailureNotice(args: FailureNoticeArgs): {
  text: string
  details?: string
} {
  return (
    startFailureNotice(args) ?? {
      text: failureNoticeText(args),
      details: agentSessionFailureDetails(args.failure, sayAgentSessionFailureTranslated)
    }
  )
}

/** The short card, only over a sentence a host wrote whole from this fact; any other text stays. */
function startFailureNotice({
  text,
  failure,
  agentName,
  hostAgentName,
  hostLabel,
  remoteHost,
  messageNotSent,
  t
}: FailureNoticeArgs): { text: string; details?: string } | undefined {
  const ending =
    failure &&
    START_FAILURE_ENDINGS.find((context) =>
      [agentName, hostAgentName, undefined].some(
        (name) =>
          text === agentSessionFailureSentence(failure, 'row', { ...context, agentName: name })
      )
    )
  return (
    ending &&
    agentSessionStartNotice(
      failure,
      {
        agentName,
        hostName: structuredAgentSessionHostPlace(remoteHost, hostLabel, t),
        messageNotSent,
        command: 'command' in ending ? ending.command : undefined
      },
      sayAgentSessionFailureTranslated,
      sayAgentSessionStartNoticeTranslated
    )
  )
}

function failureNoticeText({
  text,
  failure,
  agentName,
  hostAgentName,
  view,
  hostLabel,
  remoteHost,
  wslDistro,
  t
}: FailureNoticeArgs): string {
  if (failure?.kind === 'sessionBackendChanged') {
    return antigravityRestartText(text, t)
  }
  if (failure?.kind === 'commandUnavailable') {
    return commandUnavailableText(text, sayAgentSessionFailureTranslated)
  }
  if (failure) {
    // Reword only text fully described by its fact; other host text may carry command advice.
    if (REWORDABLE_FAILURE_KINDS.has(failure.kind) || failure.startProblem) {
      const factWordsName =
        failure.kind === 'sessionRestoredWithHistory' || failure.kind === 'hostDiskFull'
          ? (hostAgentName ?? agentName)
          : agentName
      // Some hosts record these words without the agent's name.
      const factSurface = FAILURE_SURFACES.find((surface) =>
        [factWordsName, undefined].some(
          (name) => text === agentSessionFailureSentence(failure, surface, { agentName: name })
        )
      )
      if (factSurface) {
        return agentSessionFailureSentence(
          failure,
          factSurface,
          { agentName, view },
          sayAgentSessionFailureTranslated
        )
      }
    }
    // The host can't tell it's a WSL host; name the distro only over its plain not-installed words.
    if (failure.kind === 'cliMissing' && wslDistro) {
      const wslMissingSurface = FAILURE_SURFACES.find(
        (surface) => text === agentSessionFailureSentence(failure, surface, { agentName })
      )
      if (wslMissingSurface) {
        return agentSessionFailureSentence(
          failure,
          wslMissingSurface,
          { agentName, wslDistro },
          sayAgentSessionFailureTranslated
        )
      }
    }
    // The host calls itself this computer; a too-old CLI's words name the host as this reader does.
    if (
      failure.kind === 'startFailed' &&
      agentCliInstallationFailureWords(failure.refusal, sayAgentSessionFailureEnglish)
    ) {
      const cliTooOldSurface = FAILURE_SURFACES.find(
        (surface) => text === agentSessionFailureSentence(failure, surface, { agentName })
      )
      if (cliTooOldSurface) {
        return agentSessionFailureSentence(
          failure,
          cliTooOldSurface,
          { agentName, hostName: structuredAgentSessionHostPlace(remoteHost, hostLabel, t) },
          sayAgentSessionFailureTranslated
        )
      }
    }
  }
  return agentSessionRestartNoteText(text, t) ?? agentSessionGoalControlWords(text)
}
