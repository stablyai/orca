import { codebuddyCredentialWatchPaths } from '../providers/codebuddy/codebuddy-credentials'
import { join } from 'node:path'
import { resolveGrokHomeDir } from '../../../shared/agent-hook-listener/providers/grok/grok-session-paths'
import { getCodexHomePath } from '../providers/codex/codex-backend-auth'

export type CredentialWatchedProvider = 'claude' | 'codex' | 'kimi' | 'grok' | 'codebuddy'

export const CREDENTIAL_WATCHED_PROVIDERS: readonly CredentialWatchedProvider[] = [
  'claude',
  'codex',
  'kimi',
  'grok',
  'codebuddy'
]

export function claudeCredentialWatchPaths(configDir: string | null | undefined): string[] {
  return configDir ? [join(configDir, '.credentials.json')] : []
}

export function codexCredentialWatchPaths(codexHomePath: string | null | undefined): string[] {
  return [join(getCodexHomePath(codexHomePath), 'auth.json')]
}

export function kimiCredentialWatchPaths(kimiHomePath: string | null | undefined): string[] {
  if (!kimiHomePath) {
    return []
  }
  const credentialsDir = join(kimiHomePath, 'credentials')
  return [join(credentialsDir, 'kimi-code.json'), credentialsDir]
}

export function grokCredentialWatchPaths(grokHomePath: string | null | undefined): string[] {
  return [join(grokHomePath || resolveGrokHomeDir(), 'auth.json')]
}

export function hostCredentialWatchPaths(
  provider: CredentialWatchedProvider,
  homeOrConfigDir: string | null | undefined
): string[] {
  if (provider === 'claude') {
    return claudeCredentialWatchPaths(homeOrConfigDir)
  }
  if (provider === 'codex') {
    return codexCredentialWatchPaths(homeOrConfigDir)
  }
  if (provider === 'codebuddy') {
    return codebuddyCredentialWatchPaths(homeOrConfigDir)
  }
  return provider === 'grok'
    ? grokCredentialWatchPaths(homeOrConfigDir)
    : kimiCredentialWatchPaths(homeOrConfigDir)
}
