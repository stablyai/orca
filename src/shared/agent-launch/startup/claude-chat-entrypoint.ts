import { overlayEnvironmentVariables } from '../../shell/launch/environment-overlay'

export const CLAUDE_ENTRYPOINT_ENV = 'CLAUDE_CODE_ENTRYPOINT'
export const CLAUDE_HOOK_HOST_ENV = 'ORCA_CLAUDE_HOOK_HOST'
const ORCA_CLAUDE_CHAT_ENTRYPOINT = 'orca'

/** Only structured chats own this identity; other Claude processes retain their CLI default. */
export function withOrcaClaudeChatEntrypoint(
  env: Readonly<Record<string, string>>,
  platform: NodeJS.Platform,
  verifiedDrain?: string
): Record<string, string> {
  return overlayEnvironmentVariables(
    env,
    {
      [CLAUDE_ENTRYPOINT_ENV]: ORCA_CLAUDE_CHAT_ENTRYPOINT,
      [CLAUDE_HOOK_HOST_ENV]: verifiedDrain ?? ''
    },
    platform
  )
}
