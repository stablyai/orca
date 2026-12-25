import type { SessionOptionValue } from '../../../../../../shared/native-chat/input/native-chat-session-options'

type CommandStartup = {
  command?: string
  sessionOptions?: Record<string, SessionOptionValue>
  launchSessionOptions?: Record<string, SessionOptionValue>
}

/** The options a startup's own command applies, which main records for paired phones. */
export function commandSessionOptions(startup: CommandStartup | null | undefined): {
  launchSessionOptions?: Record<string, SessionOptionValue>
} {
  const values = startup?.command ? (startup.launchSessionOptions ?? startup.sessionOptions) : null
  return values ? { launchSessionOptions: values } : {}
}
