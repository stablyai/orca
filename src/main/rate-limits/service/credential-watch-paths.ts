import { join } from 'node:path'
import { resolveGrokHomeDir } from '../../../shared/agent-hook-listener/providers/grok/grok-session-paths'
import { getCodexHomePath } from '../providers/codex/codex-backend-auth'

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
