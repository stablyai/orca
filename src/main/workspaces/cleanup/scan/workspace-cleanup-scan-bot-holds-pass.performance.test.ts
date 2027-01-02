import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { WORKSPACE_CLEANUP_RULE_GRACE_MS } from '#shared/workspace-cleanup/workspace-cleanup-evaluation'
import { getDefaultWorkspaceCleanupRules } from '#shared/workspace-cleanup/workspace-cleanup-policy'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { BotItemsStore } from '../../../bots/items/bot-items-store'
import { partialRuntimeStore } from '../../../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrchestrationDb } from '../../../runtime/orchestration/db/orchestration-db'
import { scanWorkspaceCleanup } from './workspace-cleanup-scan'
import type { WorkspaceCleanupBotHoldsRuntime } from './workspace-cleanup-scan-bot-holds'

const NOW = 1_800_000_000_000
const OLD_ACTIVITY = NOW - WORKSPACE_CLEANUP_RULE_GRACE_MS - 60_000
const cleanups: (() => void)[] = []

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()!()
  }
})

describe('manual Review Workspaces per-pass probe bounds', () => {
  // Guards STA-25077 (regression from #61384): manual Review Workspaces scans resolve orchestration DB, bot catalog, and bot-items store once per pass across N repos.
  it('probes orchestration DB, bot catalog, and bot-items store once per manual scan pass across many local repos while preserving holds and fail-closed errors', async () => {
    const REPO_COUNT = 20
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-per-repo-probes-')))
    const receiptOnlyDb = new OrchestrationDb(':memory:')
    const activeDb = new OrchestrationDb(':memory:')
    const itemsStore = BotItemsStore.open(':memory:')
    cleanups.push(() => {
      vi.useRealTimers()
      receiptOnlyDb.close()
      activeDb.close()
      itemsStore.dispose()
      rmSync(root, { recursive: true, force: true })
    })

    const repos: Repo[] = Array.from({ length: REPO_COUNT }, (_, i) => ({
      id: `repo-${i}`,
      path: join(root, `folder-${i}`),
      displayName: `folder-${i}`,
      badgeColor: '',
      addedAt: 0,
      kind: 'folder'
    }))
    const allMeta: Record<string, WorktreeMeta> = {}
    for (const repo of repos) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies lastActivityAt so folder scan needs no fs.stat.
      allMeta[`${repo.id}::${repo.path}`] = { lastActivityAt: NOW } as unknown as WorktreeMeta
    }
    const bots = Array.from({ length: 10 }, (_, i) => ({
      id: `bot-${i}`,
      folderWorkspaceId: `bot-home-${i}`
    }))

    const makeStore = (getBotsSpy: () => typeof bots) =>
      partialRuntimeStore({
        getRepos: () => repos,
        getSettings: () => ({ workspaceCleanupPolicy: getDefaultWorkspaceCleanupRules() }),
        getGitHubCache: () => ({ pr: {}, issue: {} }),
        getAllWorktreeMeta: () => allMeta,
        getWorktreeMeta: (id) => allMeta[id],
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bot-home keys read only folderWorkspaceId.
        getBots: getBotsSpy as unknown as NonNullable<
          ReturnType<typeof partialRuntimeStore>['getBots']
        >,
        listAutomations: () => [],
        listAutomationRuns: () => []
      })

    // Case 1: open orchestration DB + delayed botItems.existingStore across 2 concurrent repo lanes.
    {
      const getBotsSpy = vi.fn(() => bots)
      const getOrchestrationDbSpy = vi.fn(() => receiptOnlyDb)
      const existingStoreSpy = vi.fn(async () => {
        await new Promise<void>((resolve) => setImmediate(resolve))
        return null
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: manual bot-hold scan calls only existingStore.
      const botItems = {
        existingStore: existingStoreSpy
      } as unknown as NonNullable<WorkspaceCleanupBotHoldsRuntime['parts']['bots']['botItems']>

      const result = await scanWorkspaceCleanup(
        makeStore(getBotsSpy),
        { includeAllWorkspaces: true, scanId: 'sta-25077-receipt-only' },
        {
          getOrchestrationDb: getOrchestrationDbSpy,
          botHoldsRuntime: {
            parts: {
              bots: {
                botItems
              },
              host: {
                readStoreInstallationId: async () => 'install-1'
              },
              orchestration: { getExistingOrchestrationDb: () => null },
              commands: { hostPRCache: null }
            }
          }
        }
      )

      expect(result.candidates).toHaveLength(REPO_COUNT)
      expect(getOrchestrationDbSpy).toHaveBeenCalledTimes(1)
      expect(getBotsSpy).toHaveBeenCalledTimes(1)
      expect(existingStoreSpy).toHaveBeenCalledTimes(1)
    }

    // Case 2: absent orchestration DB (via runtime fallback) and absent bot-items store.
    {
      const getBotsSpy = vi.fn(() => bots)
      const runtimeGetDbSpy = vi.fn(() => null)
      const existingStoreSpy = vi.fn(async () => null)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: manual bot-hold scan calls only existingStore.
      const botItems = {
        existingStore: existingStoreSpy
      } as unknown as NonNullable<WorkspaceCleanupBotHoldsRuntime['parts']['bots']['botItems']>

      const result = await scanWorkspaceCleanup(
        makeStore(getBotsSpy),
        { includeAllWorkspaces: true, scanId: 'sta-25077-absent' },
        {
          botHoldsRuntime: {
            parts: {
              bots: {
                botItems
              },
              host: {
                readStoreInstallationId: async () => 'install-1'
              },
              orchestration: { getExistingOrchestrationDb: runtimeGetDbSpy },
              commands: { hostPRCache: null }
            }
          }
        }
      )

      expect(result.candidates).toHaveLength(REPO_COUNT)
      expect(runtimeGetDbSpy).toHaveBeenCalledTimes(1)
      expect(getBotsSpy).toHaveBeenCalledTimes(1)
      expect(existingStoreSpy).toHaveBeenCalledTimes(1)
    }

    // Case 3a: unreadable orchestration DB alone probes once and fails closed on every repo.
    {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const getBotsSpy = vi.fn(() => bots)
        const getOrchestrationDbSpy = vi.fn(() => {
          throw new Error('SQLITE_CORRUPT')
        })
        const existingStoreSpy = vi.fn(async () => null)
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: manual bot-hold scan calls only existingStore.
        const botItems = {
          existingStore: existingStoreSpy
        } as unknown as NonNullable<WorkspaceCleanupBotHoldsRuntime['parts']['bots']['botItems']>

        const result = await scanWorkspaceCleanup(
          makeStore(getBotsSpy),
          { includeAllWorkspaces: true, scanId: 'sta-25077-corrupt-db' },
          {
            getOrchestrationDb: getOrchestrationDbSpy,
            botHoldsRuntime: {
              parts: {
                bots: {
                  botItems
                },
                host: {
                  readStoreInstallationId: async () => 'install-1'
                },
                orchestration: { getExistingOrchestrationDb: () => null },
                commands: { hostPRCache: null }
              }
            }
          }
        )

        expect(result.candidates).toHaveLength(REPO_COUNT)
        expect(getOrchestrationDbSpy).toHaveBeenCalledTimes(1)
        expect(getBotsSpy).toHaveBeenCalledTimes(1)
        expect(existingStoreSpy).toHaveBeenCalledTimes(1)
        expect(result.candidates.every((c) => c.blockers.includes('bot-storage-unverified'))).toBe(
          true
        )
      } finally {
        warnSpy.mockRestore()
      }
    }

    // Case 3b: unreadable bot-items store alone probes once and fails closed on every repo.
    {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const getBotsSpy = vi.fn(() => bots)
        const getOrchestrationDbSpy = vi.fn(() => null)
        const existingStoreSpy = vi.fn(async () => {
          throw new Error('EACCES')
        })
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: manual bot-hold scan calls only existingStore.
        const botItems = {
          existingStore: existingStoreSpy
        } as unknown as NonNullable<WorkspaceCleanupBotHoldsRuntime['parts']['bots']['botItems']>

        const result = await scanWorkspaceCleanup(
          makeStore(getBotsSpy),
          { includeAllWorkspaces: true, scanId: 'sta-25077-corrupt-items' },
          {
            getOrchestrationDb: getOrchestrationDbSpy,
            botHoldsRuntime: {
              parts: {
                bots: {
                  botItems
                },
                host: {
                  readStoreInstallationId: async () => 'install-1'
                },
                orchestration: { getExistingOrchestrationDb: () => null },
                commands: { hostPRCache: null }
              }
            }
          }
        )

        expect(result.candidates).toHaveLength(REPO_COUNT)
        expect(getOrchestrationDbSpy).toHaveBeenCalledTimes(1)
        expect(getBotsSpy).toHaveBeenCalledTimes(1)
        expect(existingStoreSpy).toHaveBeenCalledTimes(1)
        expect(result.candidates.every((c) => c.blockers.includes('bot-storage-unverified'))).toBe(
          true
        )
      } finally {
        warnSpy.mockRestore()
      }
    }

    // Case 4: active bot worker hold on one repo still annotates accurately with O(1) pass-level probes.
    {
      const heldRepo = repos[10]!
      const heldWtId = `${heldRepo.id}::${heldRepo.path}`
      const ts = new Date(OLD_ACTIVITY).toISOString().replace('T', ' ').slice(0, 19)
      activeDb.db.exec(
        `INSERT INTO runs(id,objective) VALUES('run-1','b');
         INSERT INTO dispatch_contexts(id,run_id,task_id,assignee_handle,status,origin_ref)
           VALUES('d1','run-1','t1','worker:d1','dispatched','bot-item:i1');`
      )
      activeDb.db
        .prepare(
          `INSERT INTO worker_dispatches(dispatch_id,state,worktree_id,agent_terminal_handle,effects)
           VALUES('d1','ready',?,'worker:d1',?)`
        )
        .run(
          heldWtId,
          JSON.stringify([{ kind: 'worktree', id: heldWtId, action: 'created_child' }])
        )
      activeDb.db
        .prepare(
          `INSERT INTO worker_terminal_resources(id,origin_dispatch_id,owner_dispatch_id,worktree_id,terminal_handle,ownership_state,release_state,created_at)
           VALUES('res-1','d1','d1',?,'worker:d1','owned','retained',?)`
        )
        .run(heldWtId, ts)

      const getBotsSpy = vi.fn(() => bots)
      const getOrchestrationDbSpy = vi.fn(() => activeDb)
      const existingStoreSpy = vi.fn(async () => ({
        activeCleanupHolds: async (q: Parameters<BotItemsStore['activeCleanupHolds']>[0]) =>
          itemsStore.activeCleanupHolds(q)
      }))
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: manual bot-hold scan calls only existingStore -> activeCleanupHolds.
      const botItems = {
        existingStore: existingStoreSpy
      } as unknown as NonNullable<WorkspaceCleanupBotHoldsRuntime['parts']['bots']['botItems']>

      const result = await scanWorkspaceCleanup(
        makeStore(getBotsSpy),
        { includeAllWorkspaces: true, scanId: 'sta-25077-active-hold' },
        {
          getOrchestrationDb: getOrchestrationDbSpy,
          botHoldsRuntime: {
            parts: {
              bots: {
                botItems
              },
              host: {
                readStoreInstallationId: async () => 'install-1'
              },
              orchestration: { getExistingOrchestrationDb: () => null },
              commands: { hostPRCache: null }
            }
          }
        }
      )

      const byId = new Map(result.candidates.map((c) => [c.worktreeId, c]))
      expect(byId.get(heldWtId)?.blockers).toContain('bot-work-active')
      expect(
        result.candidates
          .filter((c) => c.worktreeId !== heldWtId)
          .every((c) => !c.blockers.includes('bot-work-active'))
      ).toBe(true)
      expect(getOrchestrationDbSpy).toHaveBeenCalledTimes(1)
      expect(getBotsSpy).toHaveBeenCalledTimes(1)
      expect(existingStoreSpy).toHaveBeenCalledTimes(1)
    }
  })
})
