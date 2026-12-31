import type { CliErrorContext } from '../output/cli-error-context'

// Commands that take an agent's resume command; elsewhere these codes have other causes.
const RESUMING_COMMANDS: ReadonlySet<string> = new Set([
  'terminal create',
  'terminal split',
  'terminal send'
])

export const CHAT_OWNED_RESUME_EXPLANATION =
  'This command could resume a conversation that belongs to an Orca chat, so Orca blocked it. Two agents must never write to the same conversation.'

export const CHAT_OWNED_RESUME_RECOVERY = {
  nextSteps: [
    'To keep the same conversation, continue in its chat. If Agent Session History lists it, Resume there opens that chat again.',
    'For Claude, `claude --resume <conversation id> --fork-session` starts a copy in the terminal. The copy keeps the history and gets a new conversation ID.'
  ]
}

export function isChatOwnedResumeRefusal(
  code: string | undefined,
  { commandPath }: CliErrorContext
): boolean {
  return (
    (code === 'agent_session_conflict' || code === 'agent_session_ownership_unknown') &&
    RESUMING_COMMANDS.has(commandPath?.join(' ') ?? '')
  )
}
