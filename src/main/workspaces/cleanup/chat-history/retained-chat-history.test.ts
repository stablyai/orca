// @orca-isolated-worker -- The real journal reader and writer run in worker bundles.
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { BotItemBotActor } from '../../../bots/bot-items-input'
import type { Bot } from '../../../../shared/bot-types'
import { BotItemsStore } from '../../../bots/bot-items-store'
import { BotItemWriteRevisions } from '../../../bots/bot-item-write-revisions'
import type { RuntimeWorktreePsSummary } from '../../../../shared/worktree/catalog/runtime-worktree-contracts'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import {
  seedTestAgentSessionRecordStore,
  withTestAgentSessionDatabase
} from '../../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { partialRuntimeStore } from '../../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { WorktreeTerminalMutationLock } from '../../../runtime/workspaces/lifecycle/worktree-terminal-mutation-lock'
import { previewRetainedChatHistory, sweepRetainedChatHistory } from './retained-chat-history'

it('reclaims history from the oldest eligible chat, keeping the workspaces of workers and open items', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-retained-chat-test-'))
  const items = BotItemsStore.open(':memory:')
  try {
    const worktrees: RuntimeWorktreePsSummary[] = []
    for (const name of ['item', 'worker', 'idle']) {
      const path = join(root, name)
      await mkdir(path)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the cleanup inventory and refs are used.
      worktrees.push({
        worktreeId: `repo::${path}`,
        repoId: 'repo',
        path,
        branch: name,
        isMainWorktree: name === 'idle',
        isPinned: name === 'idle',
        hasAttachedPty: false,
        agents: [],
        liveTerminalCount: name === 'worker' ? 1 : 0
      } as unknown as RuntimeWorktreePsSummary)
    }
    const old = Date.UTC(2020, 0, 1)
    const idleIds = Array.from({ length: 10 }, (_, index) => `retained-idle-${index}`)
    const records = [
      { sessionId: 'item-chat', worktree: worktrees[0] },
      { sessionId: 'worker-chat', worktree: worktrees[1] },
      { sessionId: 'retained-home', worktree: worktrees[2] },
      ...idleIds.map((sessionId) => ({ sessionId, worktree: worktrees[2] })),
      { sessionId: 'item-owner-tab', worktree: worktrees[0] }
    ].map(({ sessionId, worktree }, index) =>
      agentSessionRecordFixture({
        sessionId,
        createdAt: old + index,
        location: {
          workspaceId: worktree.worktreeId,
          workspaceKind: 'git-worktree'
        }
      })
    )
    await seedTestAgentSessionRecordStore(root, {
      records,
      sessionTabs: [{ tabId: 'tab-item-owner', sessionId: 'item-owner-tab' }]
    })
    await withTestAgentSessionDatabase(root, (db) => {
      for (const record of records) {
        db.prepare(`INSERT INTO journal_chat_state(session_id, workspace_id, epoch, last_activity_at)
          VALUES(?,?,'current',?)`).run(
          record.sessionId,
          record.location.workspaceId,
          record.createdAt
        )
        db.prepare(`INSERT INTO journal_items(session_id,epoch,item_id,ordinal,revision,sequence,
          sequence_index,owner_fence,payload_json) VALUES(?,'current','item',1,1,1,0,1,?)`).run(
          record.sessionId,
          JSON.stringify({ text: 'x'.repeat(256 * 1024) })
        )
      }
    })
    const actor: BotItemBotActor = { kind: 'bot', botId: 'bot', chatId: 'item-owner-tab' }
    items.add(
      {
        ownerBotId: actor.botId,
        chatId: actor.chatId,
        source: { kind: 'chat', title: null },
        title: 'Keep this workspace',
        status: 'working',
        links: []
      },
      actor
    )
    const journal = await openTestAgentSessionDatabase(root)
    const recordStore = await openTestAgentSessionRecordStore(root)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no provider, only the local store and sweep lane.
    setStructuredAgentSessionHost({
      deps: { store: recordStore },
      serialize: <T>(_id: string, action: () => Promise<T>) => action(),
      hasSession: () => false,
      isSessionTabVisible: recordStore.isSessionTabVisible,
      mutations: { removeStatus: () => {} }
    } as unknown as Parameters<typeof setStructuredAgentSessionHost>[0])
    const runtimeStore = partialRuntimeStore({
      getRepos: () => [
        { id: 'repo', path: root, displayName: 'repo', badgeColor: 'blue', addedAt: 0 }
      ],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retention only reads the bot Home pointers.
      getBots: () => [{ chatSessionId: 'retained-home' } as Bot]
    })
    const terminals = new WorktreeTerminalMutationLock()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime API narrowed to its inventory, fence and item stores.
    const runtime = {
      getWorktreePs: async () => ({ worktrees, truncated: false }),
      getExistingOrchestrationDb: () => null,
      tryAcquireWorktreeTerminalFence: (id: string) => terminals.tryAcquireExclusive(id),
      botItems: { existingStore: async () => items, itemWrites: new BotItemWriteRevisions() }
    } as unknown as OrcaRuntimeService
    const before = await recordStore.retainedHistoryUsage(Number.MAX_SAFE_INTEGER)
    const limitBytes = before.usedBytes - (8 * 256 + 128) * 1024
    const pass = { runtime, store: runtimeStore, limitBytes }
    const oldest = records.find(({ sessionId }) => sessionId === idleIds[0])!
    expect(
      await recordStore.forgetIdleChat(
        {
          sessionId: oldest.sessionId,
          location: oldest.location,
          idleBefore: oldest.createdAt + 1000,
          keepOpen: true,
          retainedHistoryLimitBytes: before.usedBytes
        },
        async () => true
      )
    ).toBe(false)
    expect(recordStore.getRecord(oldest.sessionId)).toBeDefined()

    expect(await recordStore.retainedHistoryUsage(limitBytes)).toMatchObject({
      reclaimPending: false,
      chats: expect.arrayContaining([{ sessionId: idleIds[0], lastActivityAt: old + 3 }])
    })

    expect((await previewRetainedChatHistory(pass))?.chats.map((chat) => chat.sessionId)).toEqual(
      idleIds.slice(0, 9)
    )
    // A terminal starts after preview while the inventory still shows a recently quiet checkout.
    const releaseSpawn = await terminals.acquire(worktrees[2].worktreeId, 'shared')
    try {
      expect(await sweepRetainedChatHistory(pass)).toMatchObject({ deleted: 0, failed: 0 })
    } finally {
      releaseSpawn()
    }
    const usage = recordStore.retainedHistoryUsage.bind(recordStore)
    const usageSpy = vi
      .spyOn(recordStore, 'retainedHistoryUsage')
      .mockImplementationOnce(usage)
      .mockRejectedValueOnce(new Error('journal read failed'))
    try {
      expect(await sweepRetainedChatHistory(pass)).toMatchObject({
        state: 'over-limit',
        deleted: 9,
        failed: 0,
        usageError: 'journal read failed'
      })
    } finally {
      usageSpy.mockRestore()
    }
    expect(
      recordStore
        .listRecords()
        .map((record) => record.sessionId)
        .sort()
    ).toEqual(['item-chat', 'item-owner-tab', 'retained-home', idleIds[9], 'worker-chat'])
    journal.requestSweep()
    await expect
      .poll(async () => (await recordStore.retainedHistoryUsage(limitBytes)).usedBytes, {
        timeout: 15_000
      })
      .toBeLessThanOrEqual(limitBytes - Math.floor(limitBytes / 100))
  } finally {
    setStructuredAgentSessionHost(null)
    items.dispose()
    await closeTestAgentSessionDatabase(root)
    await rm(root, { recursive: true, force: true })
  }
})
