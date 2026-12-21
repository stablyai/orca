import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionProviderHandleLink } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  agentSessionProviderHandleKey,
  claudeProviderHandle,
  codexProviderHandle
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'

export const NOW = 1_800_000_000_000
export const HOMES = {
  claude: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude-work' },
  codex: { variable: 'CODEX_HOME', path: '/home/dev/.codex-work' },
  pi: { variable: 'PI_CODING_AGENT_DIR', path: '/home/dev/.pi' }
} as const

/** A chain of these IDs: a repeated ID resumes, a new one forks from the link before. */
export function ownedLinks(provider: string, nativeIds: readonly string[], prefix: string) {
  const links: AgentSessionProviderHandleLink[] = []
  for (const [i, nativeId] of nativeIds.entries()) {
    const previous = links.at(-1)?.handle
    links.push({
      linkId: `${prefix}-l${i}`,
      handle:
        provider === 'claude'
          ? claudeProviderHandle(nativeId, null)
          : provider === 'codex'
            ? codexProviderHandle(nativeId)
            : { transport: 'jsonl-rpc', agent: provider, nativeId },
      ...(!previous
        ? { origin: 'created' }
        : previous.nativeId === nativeId
          ? { origin: 'resumed' }
          : { origin: 'forked', forkedFromKey: agentSessionProviderHandleKey(previous) }),
      mintedAtFence: i + 1,
      observedAt: NOW - 1000
    })
  }
  return links
}

/** A released chat whose chain holds these native IDs. */
export function releasedChat(
  sessionId: string,
  provider: keyof typeof HOMES,
  nativeIds: readonly string[],
  overrides: Partial<AgentSessionRecord> = {}
): AgentSessionRecord {
  const lease = agentSessionLeaseFixture({
    sessionId,
    claimStatus: 'released',
    ownerProcess: null,
    reservedSpawnToken: null,
    provenHandleLinkId: null,
    runtimeFence: 2,
    unreconciled: false
  })
  return {
    ...agentSessionRecordFixture(lease),
    sessionId,
    provider,
    accountHome: HOMES[provider],
    providerHandleChain: ownedLinks(provider, nativeIds, sessionId),
    lease,
    createdAt: NOW - 100_000,
    updatedAt: NOW - 50_000,
    ...overrides
  }
}
