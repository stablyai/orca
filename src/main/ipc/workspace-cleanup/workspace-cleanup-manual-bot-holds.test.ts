import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  WORKSPACE_CLEANUP_BULK_SELECT_EXCLUSIONS,
  canQueueWorkspaceCleanupCandidate
} from '../../../shared/workspace-cleanup/workspace-cleanup'
import { BotItemsStore } from '../../bots/bot-items-store'
import type { BotItemsRemote } from '../../bots/bot-items-ops'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { WorkspaceCleanupBotHoldsRuntime } from './workspace-cleanup-scan-bot-holds'
import { scanWorkspaceCleanup } from './workspace-cleanup-scan'

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()!()
  }
})

function createRepoWithWorktrees(names: readonly string[]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-manual-bot-holds-')))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  const repoPath = join(root, 'repo')
  const env: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))
  )
  const cfg = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com']
  execFileSync('git', ['init', '-b', 'main', repoPath], { env })
  writeFileSync(join(repoPath, 'README.md'), 'init\n')
  execFileSync('git', [...cfg, 'add', '.'], { cwd: repoPath, env })
  execFileSync('git', [...cfg, 'commit', '-m', 'init'], { cwd: repoPath, env })
  const paths: Record<string, string> = {}
  for (const name of names) {
    const wtPath = join(root, name)
    execFileSync('git', ['worktree', 'add', '-b', `bot/${name}`, wtPath, 'main'], {
      cwd: repoPath,
      env
    })
    paths[name] = wtPath
  }
  const repo: Repo = {
    id: 'repo-1',
    path: repoPath,
    displayName: 'app',
    badgeColor: '#000',
    addedAt: 0
  }
  return { root, repo, paths }
}

describe('manual Review workspaces bot hold wiring', () => {
  it('surfaces bot-work-active, bot-workspace-shared, and folder file holds in one pass snapshot', async () => {
    const { root, repo, paths } = createRepoWithWorktrees(['active', 'shared', 'plain'])
    const folderPath = join(root, 'notes-folder')
    mkdirSync(folderPath, { recursive: true })
    const folderRepo: Repo = {
      id: 'folder-1',
      path: folderPath,
      displayName: 'notes',
      badgeColor: '#000',
      addedAt: 0,
      kind: 'folder'
    }
    const [activeId, sharedId, plainId, folderId] = [
      `${repo.id}::${paths.active}`,
      `${repo.id}::${paths.shared}`,
      `${repo.id}::${paths.plain}`,
      `${folderRepo.id}::${folderPath}`
    ]

    const db = new OrchestrationDb(':memory:')
    cleanups.push(() => db.close())
    db.db
      .prepare(
        `INSERT INTO worker_dispatches (dispatch_id, state, worktree_id) VALUES ('d1', 'ready', ?)`
      )
      .run(activeId)

    const items = BotItemsStore.open(':memory:')
    cleanups.push(() => items.dispose())
    items.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'chat-1',
        source: { kind: 'home', title: 'Home' },
        title: 'Folder note',
        status: 'working',
        links: [{ kind: 'file', ref: join(folderPath, 'plan.md') }]
      },
      { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' }
    )
    const activeCleanupHoldsSpy = vi.fn((q: Parameters<BotItemsStore['activeCleanupHolds']>[0]) =>
      items.activeCleanupHolds(q)
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: manual bot-hold scan calls only activeCleanupHolds on the bot-items remote.
    const botItemsRemote = {
      activeCleanupHolds: async (q: Parameters<BotItemsStore['activeCleanupHolds']>[0]) =>
        activeCleanupHoldsSpy(q)
    } as unknown as BotItemsRemote
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: automation index reads only enabled/workspaceMode/workspaceId/bot fields.
    const recurringAuto = {
      id: 'auto-1',
      name: 'Recurring',
      enabled: true,
      bot: { botId: 'bot-1', runsIn: 'existing', resultsTo: 'none' },
      workspaceMode: 'existing',
      workspaceId: sharedId
    } as unknown as Automation
    const store = partialRuntimeStore({
      getRepos: () => [repo, folderRepo],
      getGitHubCache: () => ({ pr: {}, issue: {} }),
      listAutomations: () => [recurringAuto]
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: scan reads only existingStore on runtime.botItems.
    const botItems = {
      existingStore: async () => botItemsRemote
    } as unknown as NonNullable<WorkspaceCleanupBotHoldsRuntime['botItems']>

    const scan = await scanWorkspaceCleanup(
      store,
      { includeAllWorkspaces: true },
      { getOrchestrationDb: () => db, botHoldsRuntime: { botItems } }
    )

    const byId = new Map(scan.candidates.map((c) => [c.worktreeId, c]))
    expect(byId.get(activeId)?.blockers).toContain('bot-work-active')
    expect(byId.get(sharedId)?.blockers).toContain('bot-workspace-shared')
    expect(byId.get(folderId)?.blockers).toContain('bot-workspace-shared')
    expect(byId.get(plainId)?.blockers).not.toContain('bot-work-active')
    expect(byId.get(plainId)?.blockers).not.toContain('bot-workspace-shared')
    expect(activeCleanupHoldsSpy).toHaveBeenCalledTimes(1)

    const activeCandidate = byId.get(activeId)!
    expect(canQueueWorkspaceCleanupCandidate(activeCandidate)).toBe(true)
    expect(
      activeCandidate.blockers.some((b) => WORKSPACE_CLEANUP_BULK_SELECT_EXCLUSIONS.has(b))
    ).toBe(true)
  })

  it('fails closed with bot-storage-unverified when orchestration storage throws during manual scan', async () => {
    const { repo, paths } = createRepoWithWorktrees(['wt'])
    const store = partialRuntimeStore({
      getRepos: () => [repo],
      getGitHubCache: () => ({ pr: {}, issue: {} })
    })
    const scan = await scanWorkspaceCleanup(
      store,
      { worktreeIds: [`${repo.id}::${paths.wt}`] },
      {
        getOrchestrationDb: () => {
          throw new Error('SQLITE_CORRUPT')
        },
        botHoldsRuntime: {}
      }
    )
    expect(scan.candidates[0]?.blockers).toContain('bot-storage-unverified')
  })
})
