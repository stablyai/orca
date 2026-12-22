import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  encodePersistedAgentSessionProviderHandleChain,
  type AgentSessionProviderHandleLink
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  agentSessionProviderHandleKey,
  claudeProviderHandle,
  codexProviderHandle
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { runJournalTransaction } from '../../../native-chat/agent-session-journal/database/journal-database'
import { openJournalDomainDatabase } from '../../../native-chat/agent-session-journal/database/journal-domain-database'
import { applyJournalWriterStoreEffect } from '../../../native-chat/agent-session-journal/journal-writer-store-effect'
import type Database from '../../../sqlite/sync-database'
import { writeAgentSessionOwnedConversations } from './agent-session-owned-conversations-table'
import { storedTestAgentSessionRecord } from './agent-session-record-store-persistence.test-fixture'
import type { AgentSessionStoreMutation } from './agent-session-store-mutation'

export const NOW = 1_800_000_000_000
export const HOMES = {
  claude: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude-work' },
  codex: { variable: 'CODEX_HOME', path: '/home/dev/.codex-work' },
  pi: { variable: 'PI_CODING_AGENT_DIR', path: '/home/dev/.pi' }
} as const

/** A chain of these IDs: a repeated ID resumes, a new one forks from the link before. */
function ownedLinks(provider: string, nativeIds: readonly string[], prefix: string) {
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

/** A Codex chat switched from Claude, whose handoff still holds these Claude IDs. */
export const switchedChat = (sessionId: string, claudeIds: readonly string[]) =>
  releasedChat(sessionId, 'codex', [], {
    providerContextBoundary: { operationId: 'sw', afterFence: 2, clearedAt: NOW - 10_000 },
    providerHandoff: {
      fromProvider: 'claude',
      toProvider: 'codex',
      switchedAt: NOW - 10_000,
      previousHandleChain: encodePersistedAgentSessionProviderHandleChain(
        ownedLinks('claude', claudeIds, `${sessionId}-prev`)
      ),
      previousAccountHome: HOMES.claude,
      switchBoundaryOperationId: 'sw',
      contextRequired: true
    }
  })

/** A fresh domain database; `close` shuts it before removing its folder, as Windows requires. */
export function openOwnedTestDatabase() {
  const dir = mkdtempSync(join(tmpdir(), 'orca-owned-conv-'))
  const { db } = openJournalDomainDatabase(join(dir, 'domain.db'))
  return { db, close: () => (db.close(), rmSync(dir, { recursive: true, force: true })) }
}

export function saveRecords(db: Database.Database, records: readonly AgentSessionRecord[]): void {
  const save = db.prepare('INSERT OR REPLACE INTO agent_session_records VALUES (?, ?)')
  records.forEach((r) => save.run(r.sessionId, JSON.stringify(storedTestAgentSessionRecord(r))))
}

export const applyStore = (db: Database.Database, input: AgentSessionStoreMutation) =>
  runJournalTransaction(db, () =>
    applyJournalWriterStoreEffect(db, { kind: 'store', mutation: { input } })
  )

export const forgetChat = (
  chatId: string,
  sessionIds = [chatId],
  conversations: { provider: string; providerSessionId: string }[] = []
): AgentSessionStoreMutation => ({
  kind: 'command',
  command: { kind: 'forget-chat', chatId, sessionIds, conversations, legacyTabIds: [] }
})

export function forgetIdle({ sessionId, location }: AgentSessionRecord): AgentSessionStoreMutation {
  const command = { sessionId, location, idleBefore: NOW, legacyTabIds: [], tabless: true }
  return { kind: 'command', command: { kind: 'forget-idle', ...command } }
}

export const clearChat = (sessionId: string, operationId: string, fence = 2) =>
  ({
    kind: 'clear',
    clear: {
      sessionId,
      fence,
      command: {
        command: 'clear',
        phase: 'committed',
        state: 'completed',
        callerKey: 'c',
        operationId
      },
      now: NOW
    },
    operation: { callerKey: 'c', operationId }
  }) satisfies AgentSessionStoreMutation

/** Hands `nativeId`, owned by `prior`, to another chat; 1 when the handoff wins. */
export const acceptHandoff = (db: Database.Database, nativeId: string, prior: string) =>
  runJournalTransaction(db, () => {
    db.prepare(
      'INSERT OR REPLACE INTO agent_session_owned_conversations (provider, native_id, session_id) VALUES (?, ?, ?)'
    ).run('claude', nativeId, prior)
    return writeAgentSessionOwnedConversations(db, {
      upsert: [],
      upsertOverAbsent: [{ provider: 'claude', nativeId, sessionId: 'new-owner' }],
      removeBySessionIds: []
    }).upsertOverAbsent.length
  })
