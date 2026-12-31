// The chat's failure sentences in the main process's language.
import {
  AGENT_SESSION_FAILURE_COPY,
  type AgentSessionFailureCopyId,
  type AgentSessionFailureSay
} from '#shared/agent-session/failures/agent-session-failure-copy'

export function fillPlaceholders(
  template: string,
  values: Record<string, string | undefined>
): string {
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (placeholder, name: string) => {
    const value = Object.hasOwn(values, name) ? values[name] : undefined
    return value !== undefined ? value : placeholder
  })
}

// Pieces shared with refusal notices keep their writeNotice keys; all others use failureWords.
const AGENT_FAILURE_WRITE_NOTICE_COPY_IDS: ReadonlySet<AgentSessionFailureCopyId> = new Set([
  'terminalAgentHoldsChat',
  'quitTerminalAgent',
  'startNewChat',
  'backgroundTasksRunning',
  'waitForBackgroundTasks',
  'agentStarting',
  'waitForStart',
  'agentStillWorking',
  'freeDiskSpace'
])

export function agentFailureSay(
  translate: (key: string, fallback: string) => string
): AgentSessionFailureSay {
  return (id, values) => {
    const english = AGENT_SESSION_FAILURE_COPY[id]
    // Keys stay inside translate(): the main build drops catalog keys it can't see there.
    const template = AGENT_FAILURE_WRITE_NOTICE_COPY_IDS.has(id)
      ? translate(`components.native-chat.writeNotice.${id}`, english)
      : translate(`components.native-chat.failureWords.${id}`, english)
    return values ? fillPlaceholders(template, values) : template
  }
}
