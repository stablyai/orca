import { existsSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { closeTestStores } from '../../persistence/persistence-test-harness'
import { collectManualScanBotHoldsSnapshot } from '../../ipc/workspace-cleanup/workspace-cleanup-scan-bot-holds'
import { workspaceLifecycleKey } from '../../runtime/workspaces/lifecycle/workspace-lifecycle-commands'
import { evaluateWorkspaceCleanup } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { buildBotAutomationIndex } from './workspace-cleanup-bot-holds'
import { deleteCheckedWorkspace } from './workspace-cleanup-checked-deletion'
import { createGiteaExpiryFixture, expiryGit } from './workspace-cleanup-gitea-expiry.test-fixture'

const fixtures: ReturnType<typeof createGiteaExpiryFixture>[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  fixtures.forEach((s) => s.closeItems())
  await closeTestStores()
  fixtures.splice(0).forEach((s) => s.removeRoot())
})

// #67050: the PR URL must have the same freshness decision when queried and when applied.
it.each(['initial', 'delta'] as const)(
  'preserves an active PR-only item across %s scan expiry',
  async (phase) => {
    const verifiedAt = 2_000_000_000_000
    let clock = verifiedAt + 5 * 60 * 1000 - 1
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
    const s = createGiteaExpiryFixture(verifiedAt)
    fixtures.push(s)
    s.items.add(
      {
        ownerBotId: 'bot',
        chatId: 'chat',
        source: { kind: 'home', title: 'Home' },
        title: 'Review remains active',
        status: 'working',
        links: [{ kind: 'pr', ref: s.url }]
      },
      { kind: 'bot', botId: 'bot', chatId: 'chat' }
    )
    if (phase === 'delta') {
      s.store.setWorktreeMeta(s.target, { linkedGiteaPR: null })
    }
    const snapshot = await collectManualScanBotHoldsSnapshot({
      store: s.store,
      runtime: {},
      prCache: {},
      entries: [{ repo: s.repo, worktree: s.worktree }],
      scannedAt: clock,
      giteaReviews: s.reviews,
      shared: {
        automationIndex: buildBotAutomationIndex(s.store),
        crossStoreLineage: {},
        readOwnInstallationId: async () => {
          if (phase === 'initial') {
            clock += 2
          }
          return 'installation'
        },
        readBotHomeKeys: () => new Set(),
        readExistingBotItemsStore: async () => ({
          activeCleanupHolds: async (query) => s.items.activeCleanupHolds(query)
        })
      }
    })
    if (phase === 'delta') {
      s.store.setWorktreeMeta(s.target, { linkedGiteaPR: 99 })
      clock += 2
    }
    expect((await snapshot!.annotateCandidate(s.repo, s.candidate)).blockers).toContain(
      'bot-work-active'
    )
  }
)

// #67050: a lifecycle wait can outlive the review that made this checkout eligible.
it('keeps an unmerged checkout when its closed review expires in the lifecycle queue', async () => {
  let clock = 2_000_000_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => clock)
  const s = createGiteaExpiryFixture(clock)
  fixtures.push(s)
  const decision = evaluateWorkspaceCleanup(s.workspace.input, s.workspace.policy, clock)
  expect(decision).toEqual({ action: 'delete', reason: 'bot-workspace' })
  if (decision.action === 'keep') {
    throw new Error('expected the collected review to permit cleanup')
  }
  const key = workspaceLifecycleKey('local', s.worktree.id)
  const release = Promise.withResolvers<void>()
  const sleep = s.queue.submit(key, { kind: 'sleep', run: () => release.promise })
  const queued = Promise.withResolvers<void>()
  const unsubscribe = s.queue.revision.onChange(() => {
    if (s.queue.hints()[key]?.kind === 'delete') {
      queued.resolve()
    }
  })
  const removal = deleteCheckedWorkspace({
    runtime: s.runtime,
    store: s.store,
    workspace: s.workspace,
    recheck: decision,
    readAutomationIndex: () => buildBotAutomationIndex(s.store),
    now: () => clock
  })
  try {
    await queued.promise
    clock += 5 * 60 * 1000
    release.resolve()
    await sleep
    expect(await removal).toMatchObject({ outcome: 'kept', keptOnRecheck: true })
    expect(existsSync(s.worktree.path)).toBe(true)
    expect(expiryGit(s.repo.path, ['rev-parse', 'refs/heads/feature'])).toBe(s.head)
  } finally {
    unsubscribe()
    release.resolve()
    await removal
  }
})
