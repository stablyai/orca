import {
  resolveGrokHomeDir,
  resolveGrokSessionsDir
} from '../../../shared/agent-hook-listener/providers/grok/grok-session-paths'
import { grokAgentHostProjectsDir } from '../../../shared/agent-hook-listener/providers/grok/grok-agent-host-paths'

/** Both host layouts precede WSL so a WSL refusal never blocks a local Grok 2.0 hit; a pinned 1.x store never widens. */
export async function resolveGrokSessionTiers(
  lookup: (
    agent: 'grok' | 'grok-agent-host',
    hostDirs: readonly string[],
    wslTier: boolean
  ) => Promise<string | null>,
  pinnedSessionsDir: string | undefined,
  wslTier: boolean
): Promise<string | null> {
  const legacyHit = await lookup('grok', [pinnedSessionsDir ?? resolveGrokSessionsDir()], false)
  if (legacyHit || pinnedSessionsDir) {
    return legacyHit
  }
  const agentHostHit = await lookup(
    'grok-agent-host',
    [grokAgentHostProjectsDir(resolveGrokHomeDir())],
    false
  )
  if (agentHostHit || !wslTier) {
    return agentHostHit
  }
  return (await lookup('grok', [], true)) ?? lookup('grok-agent-host', [], true)
}
