import { readWholeAgentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import {
  AGENT_SESSION_FAILURE_COPY,
  sayAgentSessionFailureEnglish,
  type AgentSessionFailureCopyId,
  type AgentSessionFailureSay
} from '../../../shared/agent-session/failures/agent-session-failure-copy'
import { agentSessionFailureSentence } from '../../../shared/agent-session/failures/agent-session-failure-words'
import { formatUsageLimitResetClock } from '../../../shared/agent-session/failures/agent-session-usage-limit'
import { formatAgentTypeLabel } from '../../../shared/agent-status/presentation/agent-type-label'
import type { NotificationDispatchRequest } from '../../../shared/notifications/notification-settings-types'

export type NotificationTranslator = (key: string, fallback: string) => string

// Pieces shared with refusal notices keep their writeNotice keys; all others use failureWords.
const AGENT_FAILURE_WRITE_NOTICE_COPY_IDS: ReadonlySet<AgentSessionFailureCopyId> = new Set([
  'terminalAgentHoldsChat',
  'quitTerminalAgent',
  'startNewChat',
  'backgroundTasksRunning',
  'waitForBackgroundTasks',
  'agentStarting',
  'waitForStart',
  'agentStillWorking'
])

function agentFailureCopyKey(id: AgentSessionFailureCopyId): string {
  return AGENT_FAILURE_WRITE_NOTICE_COPY_IDS.has(id)
    ? `components.native-chat.writeNotice.${id}`
    : `components.native-chat.failureWords.${id}`
}

function agentFailureSay(
  translate: NotificationTranslator,
  fillPlaceholders: (template: string, values: Record<string, string | undefined>) => string
): AgentSessionFailureSay {
  return (id, values) => {
    const template = translate(agentFailureCopyKey(id), AGENT_SESSION_FAILURE_COPY[id])
    return values ? fillPlaceholders(template, values) : template
  }
}

// A failed turn's reason, in the chat's own words ("Codex hit its weekly limit. It resets at 6:39 PM.").
export function buildAgentFailureNotificationText(
  args: NotificationDispatchRequest,
  translate: NotificationTranslator,
  useEnglishCopy: boolean,
  fillPlaceholders: (template: string, values: Record<string, string | undefined>) => string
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
  const sentence = agentSessionFailureSentence(
    fact,
    'row',
    {
      ...(agentName ? { agentName } : {}),
      ...(hostName ? { hostName } : {}),
      usageLimitReset: (resetsAt) => formatUsageLimitResetClock(resetsAt)
    },
    useEnglishCopy ? sayAgentSessionFailureEnglish : agentFailureSay(translate, fillPlaceholders)
  )
  const reason = args.agentFailureReason?.trim()
  return reason ? `${sentence} ${reason}` : sentence
}
