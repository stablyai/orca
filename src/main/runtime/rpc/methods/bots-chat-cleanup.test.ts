import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../agent-session/records/agent-session-record-store-test-harness'
import { seedTestAgentSessionRecordStore } from '../../agent-session/records/agent-session-record-store-persistence.test-fixture'
import {
  scaleDirectory,
  scaleRecord
} from '../../agent-session/records/agent-session-scale.test-fixture'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { BOT_CHAT_CLEANUP_METHODS } from './bots-chat-cleanup'

it('only forgets a previewed, still closed chat on owner confirmation', async () => {
  const now = 1_800_000_000_000
  const root = await scaleDirectory()
  const ids = Array.from({ length: 10 }, (_, i) => `00000000-0000-4000-8000-00000000000${i}`)
  const [home, old, reopened, fresh, other, busy, current, held, promoted, unknown] = ids
  const bot = makeTestBot({ chatSessionId: home })
  const records = ids.map((id) => {
    const record = scaleRecord(id, folderWorkspaceKey(id === other ? 'w2' : 'w1'))
    return {
      ...record,
      location: { ...record.location, workspaceKind: 'folder' as const },
      lease:
        id === held
          ? record.lease
          : {
              ...record.lease,
              claimStatus: 'released' as const,
              ownerProcess: null,
              reservedSpawnToken: null
            },
      lastTurn: {
        state: id === busy ? ('open' as const) : ('settled' as const),
        at: id === fresh ? now - 24 * 3600000 : 10000
      }
    }
  })
  await seedTestAgentSessionRecordStore(root, { records, sessionTabs: [] })
  const store = await openTestAgentSessionRecordStore(root)
  await store.backfillBackgroundSessions(() => false)
  const journalDatabase = await openTestAgentSessionDatabase(root)
  for (const record of records) {
    if (record.sessionId !== unknown) {
      await journalDatabase.openSession(
        {
          sessionId: record.sessionId,
          workspaceId: record.location.workspaceId,
          hostId: 'local',
          agent: 'claude',
          providerHandle: record.providerHandleChain[0]!.handle
        },
        10000
      )
    }
  }
  const db = new OrchestrationDb(join(root, 'orchestration.db'))
  const loaded = new Set<string>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unloaded chats use the real store and journal with no attached providers.
  setStructuredAgentSessionHost({
    deps: { store, journalDatabase },
    reads: { subscriberCount: () => 0 },
    hasSession: (id: string) => loaded.has(id),
    serialize: (_id: string, fn: () => unknown) => fn(),
    mutations: { removeStatus: () => {} }
  } as unknown as StructuredAgentSessionHost)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: isolate the owner RPC from desktop windows and real bot data.
  const runtime = {
    bots: {
      assertEnabled: () => {},
      list: () => [bot, makeTestBot({ id: 'bot-2', folderWorkspaceId: 'w2' })]
    },
    lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
    botItems: { itemWrites: { value: 0 }, existingStore: async () => null },
    listAutomations: () => [],
    getOrchestrationDb: () => db,
    getExistingOrchestrationDb: () => db,
    ensureStructuredAgentSessionHost: async () => {},
    chatTabPeople: () => [],
    currentLocalStructuredSessionPresentation: () => null,
    reconcileStructuredQuestionAttention: () => {},
    answerLayoutWrite: async (fn: () => Promise<object>) => ({ ...(await fn()), frameSeq: 1 })
  } as unknown as OrcaRuntimeService
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  const [preview, deleteClosed] = BOT_CHAT_CLEANUP_METHODS
  const owner = { runtime, caller: { kind: 'desktop' as const } }
  try {
    const { chats, previewId } = await preview.handler(
      { botId: bot.id, hours: 24, callerSessionId: current },
      owner
    )
    expect(chats.map((row) => row.id).toSorted()).toEqual([old, reopened, promoted])
    const remove = (confirm: string, kind: 'desktop' | 'local-cli' = 'desktop') =>
      deleteClosed.handler({ botId: bot.id, previewId, confirm }, { runtime, caller: { kind } })
    await expect(remove(old, 'local-cli')).rejects.toThrow('Only the owner')
    await expect(remove(other)).rejects.toThrow('Preview chats again')
    await expect(remove(home)).rejects.toThrow('Preview chats again')
    await expect(remove(busy)).rejects.toThrow('Preview chats again')
    await expect(remove(current)).rejects.toThrow('Preview chats again')
    await expect(
      deleteClosed.handler({ botId: 'bot-2', previewId, confirm: old }, owner)
    ).rejects.toThrow('Preview chats again')
    const second = await preview.handler(
      { botId: bot.id, hours: 24, callerSessionId: current },
      owner
    )
    loaded.add(old)
    expect(
      await deleteClosed.handler(
        { botId: bot.id, previewId: second.previewId, confirm: old },
        owner
      )
    ).toMatchObject({ outcome: 'refused' })
    loaded.delete(old)
    bot.chatSessionId = promoted
    expect(await remove(promoted)).toMatchObject({ outcome: 'refused' })
    await store.setSessionTabVisibility(reopened, true)
    expect(await remove(reopened)).toMatchObject({ outcome: 'refused' })
    expect(await remove(old)).toMatchObject({ outcome: 'deleted' })
    expect(store.deletedChats.hasSession(old)).toBe(true)
    expect(
      store
        .listRecords()
        .map((r) => r.sessionId)
        .toSorted()
    ).toEqual([home, reopened, fresh, other, busy, current, held, promoted, unknown])
  } finally {
    clock.mockRestore()
    setStructuredAgentSessionHost(null)
    db.close()
  }
})
