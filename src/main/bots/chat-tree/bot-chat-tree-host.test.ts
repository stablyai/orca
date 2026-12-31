import { afterEach, describe, expect, it } from 'vitest'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { runtimeBotChatTreeHost } from './bot-chat-tree-host'

function runtimeWithEnsure(
  ensureStructuredAgentSessionHost: () => Promise<void>
): OrcaRuntimeService {
  return {
    parts: {
      chatHost: { ensureStructuredAgentSessionHost },
      bots: { botChatTreeIndex: undefined, botChatTreeWorkers: undefined },
      host: {},
      orchestration: {}
    }
  } as unknown as OrcaRuntimeService
}

function installRecordStore(records: readonly object[]): void {
  setStructuredAgentSessionHost({
    deps: {
      store: {
        getConversation: () => null,
        listConversations: () => [...records]
      }
    }
  } as unknown as StructuredAgentSessionHost)
}

describe('runtimeBotChatTreeHost session records', () => {
  afterEach(() => setStructuredAgentSessionHost(null))

  it('propagates structured-agent host initialization failures', async () => {
    const failure = new Error('journal_open_failed')
    const host = runtimeBotChatTreeHost(
      runtimeWithEnsure(() => Promise.reject(failure))
    )

    await expect(host.sessionRecords()).rejects.toBe(failure)
  })

  it('fails explicitly when initialization succeeds without a record store', async () => {
    const host = runtimeBotChatTreeHost(runtimeWithEnsure(async () => undefined))

    await expect(host.sessionRecords()).rejects.toThrow('structured_sessions_unavailable')
  })

  it('returns the installed record store for normal non-empty reads', async () => {
    const record = { sessionId: 'chat-1' }
    installRecordStore([record])
    const host = runtimeBotChatTreeHost(runtimeWithEnsure(async () => undefined))

    const reader = await host.sessionRecords()
    expect(reader.listRecords()).toEqual([record])
  })

  it('keeps a normal empty record store as a valid empty read', async () => {
    installRecordStore([])
    const host = runtimeBotChatTreeHost(runtimeWithEnsure(async () => undefined))

    expect((await host.sessionRecords()).listRecords()).toEqual([])
  })
})
