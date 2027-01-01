import { readWholeAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import {
  AGENT_SESSION_FAILURE_COPY,
  sayAgentSessionFailureEnglish
} from '#shared/agent-session/failures/agent-session-failure-copy'
import { agentSessionFailureSentence } from '#shared/agent-session/failures/agent-session-failure-words'
import { formatUsageLimitResetClock } from '#shared/agent-session/failures/agent-session-usage-limit'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import type { NotificationDispatchRequest } from '#shared/notifications/notification-settings-types'
import { agentFailureSay } from '../i18n/agent-failure-say'
import { getMainLanguageTag } from '../i18n/main-language-tag'

export type NotificationTranslator = (key: string, fallback: string) => string

// The words' language on this computer's clock. An OS locale already in that language keeps its own format.
function resetClockLocale(language: string): string | undefined {
  const system = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions()
  const [own, words] = [system.locale, language].map((tag) => new Intl.Locale(tag).maximize())
  return own.language === words.language && own.script === words.script
    ? undefined
    : new Intl.Locale(language, { hourCycle: system.hourCycle }).toString()
}

// A failed turn's reason, in the chat's own words ("Codex hit its weekly limit. It resets at 6:39 PM.").
export function buildAgentFailureNotificationText(
  args: NotificationDispatchRequest,
  translate: NotificationTranslator,
  useEnglishCopy: boolean
): string | null {
  // Whole, or not at all: a newer host's fact whose detail this build can't read keeps the old body.
  const fact = readWholeAgentSessionFailureFact(args.agentFailure)
  if (!fact || args.agentState !== 'done' || args.agentTurnOutcome !== 'failure') {
    return null
  }
  const agentName =
    args.agentType && args.agentType !== 'unknown'
      ? formatAgentTypeLabel(args.agentType)
      : undefined
  const hostName =
    (fact.kind === 'startFailed' || fact.kind === 'restartFailed') && fact.refusal
      ? args.executionHost
        ? translate('components.native-chat.notices.orcaStopUnnamedServer', 'the remote server')
        : translate('components.native-chat.receipt.thisComputer', 'this computer')
      : undefined
  // A language with no reset sentence (English, or a partial pack) reads the English fallback.
  const resetSentence = AGENT_SESSION_FAILURE_COPY.usageLimitResetsAt
  const language =
    useEnglishCopy ||
    translate('components.native-chat.failureWords.usageLimitResetsAt', resetSentence) ===
      resetSentence
      ? 'en'
      : getMainLanguageTag()
  return agentSessionFailureSentence(
    fact,
    'row',
    {
      ...(agentName ? { agentName } : {}),
      ...(hostName ? { hostName } : {}),
      usageLimitReset: (resetsAt) =>
        formatUsageLimitResetClock(resetsAt, Date.now(), resetClockLocale(language))
    },
    useEnglishCopy ? sayAgentSessionFailureEnglish : agentFailureSay(translate)
  )
}
