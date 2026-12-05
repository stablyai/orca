import { overlayEnvironmentVariables } from '../../shell/launch/environment-overlay'

export const CLAUDE_ENTRYPOINT_ENV = 'CLAUDE_CODE_ENTRYPOINT'
const ORCA_CLAUDE_CHAT_ENTRYPOINT = 'orca'

/** Only structured chats own this identity; other Claude processes retain their CLI default. */
export function withOrcaClaudeChatEntrypoint(
  env: Readonly<Record<string, string>>,
  platform: NodeJS.Platform
): Record<string, string> {
  return overlayEnvironmentVariables(
    env,
    { [CLAUDE_ENTRYPOINT_ENV]: ORCA_CLAUDE_CHAT_ENTRYPOINT },
    platform
  )
}

/** Strip any inherited or SDK-defaulted entrypoint so the CLI resolves its own mode. */
export function withoutClaudeChatEntrypoint(
  env: Readonly<Record<string, string>>,
  platform: NodeJS.Platform
): Record<string, string> {
  const next: Record<string, string> = {}
  const target = platform === 'win32' ? CLAUDE_ENTRYPOINT_ENV.toUpperCase() : CLAUDE_ENTRYPOINT_ENV
  for (const [key, value] of Object.entries(env)) {
    const normalized = platform === 'win32' ? key.toUpperCase() : key
    if (normalized === target) {
      continue
    }
    next[key] = value
  }
  return next
}

/** Apply Orca's chat entrypoint by default, or strip it when the launch opts out. */
export function claudeChatEntrypointEnv(
  env: Readonly<Record<string, string>>,
  platform: NodeJS.Platform,
  omitEntrypoint?: boolean
): Record<string, string> {
  return omitEntrypoint
    ? withoutClaudeChatEntrypoint(env, platform)
    : withOrcaClaudeChatEntrypoint(env, platform)
}
