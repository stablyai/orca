import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { workspaceLifecycleKey } from '../../runtime/workspaces/lifecycle/workspace-lifecycle-commands'
import { evaluateWorkspaceCleanup } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { WORKSPACE_CLEANUP_SCAN_METHOD } from '../../runtime/rpc/methods/workspaces/workspace-cleanup-scan-method'
import { getForgeProviderForRepository } from '../../source-control/forge-provider-detection'
import { buildBotAutomationIndex } from './workspace-cleanup-bot-holds'
import { deleteCheckedWorkspace } from './workspace-cleanup-checked-deletion'
import {
  createGiteaCleanupFixture,
  disposeGiteaCleanupFixtures,
  git
} from './workspace-cleanup-gitea.test-fixture'

afterEach(disposeGiteaCleanupFixtures)

const URL = 'https://codeberg.org/cleanup/example/pulls/99'

it('retains the checkout when HEAD changes during the final terminal evidence read', async () => {
  const s = await createGiteaCleanupFixture(true)
  const workspace = await s.collect()
  const decision = evaluateWorkspaceCleanup(workspace.input, workspace.policy, s.now)
  expect(decision.action).toBe('delete')
  if (decision.action === 'keep') {
    throw new Error('expected the collected merge to permit cleanup')
  }
  const readPs = s.runtime.getWorktreePs.bind(s.runtime)
  let changed = false
  let expectedHead = s.head
  vi.spyOn(s.runtime, 'getWorktreePs').mockImplementation(async (...args) => {
    const result = await readPs(...args)
    if (!changed) {
      changed = true
      writeFileSync(join(s.worktreePath, 'late.txt'), 'work committed during terminal inspection\n')
      git(s.worktreePath, ['add', 'late.txt'])
      git(s.worktreePath, ['commit', '-m', 'work during final cleanup read'])
      expectedHead = git(s.worktreePath, ['rev-parse', 'HEAD'])
    }
    return result
  })
  const outcome = await deleteCheckedWorkspace({
    runtime: s.runtime,
    store: s.store,
    workspace,
    recheck: decision,
    readAutomationIndex: () => buildBotAutomationIndex(s.store),
    now: () => s.now
  })
  expect(changed).toBe(true)
  expect(outcome.outcome).not.toBe('removed')
  expect(expectedHead).not.toBe(s.head)
  expect(existsSync(s.worktreePath)).toBe(true)
  expect(git(s.worktreePath, ['rev-parse', 'HEAD'])).toBe(expectedHead)
  expect(git(s.repoPath, ['rev-parse', 'refs/heads/feature'])).toBe(expectedHead)
  expect(readFileSync(join(s.worktreePath, 'late.txt'), 'utf8')).toBe(
    'work committed during terminal inspection\n'
  )
})

async function addActiveItem(s: Awaited<ReturnType<typeof createGiteaCleanupFixture>>) {
  await s.runtime.botItems.store(false).add(
    {
      ownerBotId: 'bot',
      chatId: 'chat',
      source: { kind: 'home', title: 'Home' },
      title: 'Review remains active',
      status: 'working',
      links: [{ kind: 'pr', ref: URL }]
    },
    { kind: 'bot', botId: 'bot', chatId: 'chat' }
  )
}

it('keeps the Git ancestry fallback offline even with a cold number-only Gitea link', async () => {
  const s = await createGiteaCleanupFixture(false, 2)
  s.failProvider()
  const unmerged = await s.collect()
  expect(unmerged.input.blockers).toContain('open-pr')
  expect(unmerged.input.git.merge?.headInDefaultBranch).toBe(false)
  expect(evaluateWorkspaceCleanup(unmerged.input, unmerged.policy, s.now).action).toBe('keep')

  git(s.repoPath, ['merge', '-s', 'ours', '--no-ff', 'feature', '-m', 'land feature ancestry'])
  const landed = await s.collect()
  expect(landed.input.git.merge?.headInDefaultBranch).toBe(true)
  expect(landed.input.git.merge?.mergedReview).toBeUndefined()
  expect(landed.input.blockers).not.toContain('open-pr')
  expect(evaluateWorkspaceCleanup(landed.input, landed.policy, s.now)).toEqual({
    action: 'delete',
    reason: 'unchanged'
  })
  expect(await s.remove(landed)).toMatchObject({ outcome: 'removed', reason: 'unchanged' })
  expect(existsSync(s.worktreePath)).toBe(false)
})

it.each(['attached', 'cached', 'cold'] as const)(
  'keeps an offline landed checkout held by an active PR-only item with %s identity',
  async (source) => {
    const s = await createGiteaCleanupFixture(false, 2)
    if (source === 'attached') {
      s.store.setWorktreeMeta(s.target, {
        linkedItems: [{ provider: 'gitea', type: 'pr', number: 99, url: URL }]
      })
    } else if (source === 'cached') {
      expect((await s.collect()).input.git.merge?.mergedReview?.containsHead).toBe(true)
    }
    s.failProvider()
    git(s.repoPath, ['merge', '-s', 'ours', '--no-ff', 'feature', '-m', 'land feature ancestry'])
    const eligible = await s.collect()
    expect(evaluateWorkspaceCleanup(eligible.input, eligible.policy, s.now)).toEqual({
      action: 'delete',
      reason: 'unchanged'
    })
    await addActiveItem(s)
    const scan = await WORKSPACE_CLEANUP_SCAN_METHOD.handler(
      { worktreeIds: [s.worktreeId] },
      { runtime: s.runtime }
    )
    expect(scan.candidates.find((row) => row.worktreeId === s.worktreeId)?.blockers).toContain(
      'bot-work-active'
    )
    const held = await s.collect()
    expect(held.input.git.merge?.headInDefaultBranch).toBe(true)
    expect(held.input.git.merge?.mergedReview).toBeUndefined()
    expect(held.input.blockers).toContain('bot-work-active')
    expect(evaluateWorkspaceCleanup(held.input, held.policy, s.now)).toMatchObject({
      action: 'keep',
      cause: 'bot-work-active'
    })
    expect(await s.remove(eligible)).toMatchObject({
      outcome: 'kept',
      keepCause: 'bot-work-active'
    })
    expect(existsSync(s.worktreePath)).toBe(true)
    expect(git(s.repoPath, ['rev-parse', 'refs/heads/feature'])).toBe(s.head)
  }
)

it('keeps a merged checkout when a PR-only item becomes active during its lifecycle wait', async () => {
  const s = await createGiteaCleanupFixture(false)
  let clock = s.now
  vi.spyOn(Date, 'now').mockImplementation(() => clock)
  const workspace = await s.collect()
  const decision = evaluateWorkspaceCleanup(workspace.input, workspace.policy, clock)
  expect(decision).toEqual({ action: 'delete', reason: 'merged' })
  if (decision.action === 'keep') {
    throw new Error('expected the collected merge to permit cleanup')
  }
  const queue = s.runtime.workspaceLifecycle
  const key = workspaceLifecycleKey('local', s.worktreeId)
  const release = Promise.withResolvers<void>()
  const sleep = queue.submit(key, { kind: 'sleep', run: () => release.promise })
  const queued = Promise.withResolvers<void>()
  const unsubscribe = queue.revision.onChange(() => {
    if (queue.hints()[key]?.kind === 'delete') {
      queued.resolve()
    }
  })
  const removal = deleteCheckedWorkspace({
    runtime: s.runtime,
    store: s.store,
    workspace,
    recheck: decision,
    readAutomationIndex: () => buildBotAutomationIndex(s.store),
    now: () => clock
  })
  try {
    await queued.promise
    clock += 10 * 60 * 1000
    await addActiveItem(s)
    release.resolve()
    await sleep
    expect(await removal).toMatchObject({
      outcome: 'kept',
      keepCause: 'bot-work-active',
      keptOnRecheck: true
    })
    expect(existsSync(s.worktreePath)).toBe(true)
    expect(git(s.repoPath, ['rev-parse', 'refs/heads/feature'])).toBe(s.head)
  } finally {
    unsubscribe()
    release.resolve()
    await removal
  }
})

it.each([
  ['a secondary review is attached', 'open-pr'],
  ['HEAD changes', 'git-unknown']
] as const)(
  'keeps a merged bot checkout when %s during its lifecycle wait',
  async (change, keepCause) => {
    const s = await createGiteaCleanupFixture(true)
    const workspace = await s.collect()
    expect(workspace.input.reasons).toContain('bot-workspace')
    expect(workspace.input.git.merge?.mergedReview?.containsHead).toBe(true)
    const decision = evaluateWorkspaceCleanup(workspace.input, workspace.policy, s.now)
    expect(decision).toMatchObject({ action: 'delete' })
    if (decision.action === 'keep') {
      throw new Error('expected the collected merge to permit cleanup')
    }
    const queue = s.runtime.workspaceLifecycle
    const key = workspaceLifecycleKey('local', s.worktreeId)
    const release = Promise.withResolvers<void>()
    const sleep = queue.submit(key, { kind: 'sleep', run: () => release.promise })
    const queued = Promise.withResolvers<void>()
    const unsubscribe = queue.revision.onChange(() => {
      if (queue.hints()[key]?.kind === 'delete') {
        queued.resolve()
      }
    })
    const removal = deleteCheckedWorkspace({
      runtime: s.runtime,
      store: s.store,
      workspace,
      recheck: decision,
      readAutomationIndex: () => buildBotAutomationIndex(s.store),
      now: () => s.now
    })
    try {
      await queued.promise
      const secondaryUrl = 'https://codeberg.org/cleanup/example/pulls/100'
      let expectedHead = s.head
      if (change === 'a secondary review is attached') {
        s.store.setWorktreeMeta(s.target, {
          linkedItems: [
            { provider: 'gitea', type: 'pr', number: 99, url: URL },
            { provider: 'gitea', type: 'pr', number: 100, url: secondaryUrl }
          ]
        })
      } else {
        writeFileSync(join(s.worktreePath, 'queued.txt'), 'work committed while cleanup waits\n')
        git(s.worktreePath, ['add', 'queued.txt'])
        git(s.worktreePath, ['commit', '-m', 'work during cleanup queue'])
        expectedHead = git(s.worktreePath, ['rev-parse', 'HEAD'])
        expect(expectedHead).not.toBe(s.head)
        expect(git(s.worktreePath, ['status', '--porcelain'])).toBe('')
      }
      expect(
        await s.runtime.botItems.store(false).activeCleanupHolds({
          dispatches: [],
          prs: [URL, secondaryUrl],
          automations: [],
          worktreePaths: [s.worktreePath]
        })
      ).toMatchObject({
        verified: true,
        dispatches: [],
        prs: [],
        automations: [],
        heldWorktreePaths: []
      })
      release.resolve()
      await sleep
      expect(await removal).toMatchObject({ outcome: 'kept', keepCause, keptOnRecheck: true })
      expect(existsSync(s.worktreePath)).toBe(true)
      expect(git(s.worktreePath, ['rev-parse', 'HEAD'])).toBe(expectedHead)
      expect(git(s.repoPath, ['rev-parse', 'refs/heads/feature'])).toBe(expectedHead)
      if (change === 'HEAD changes') {
        expect(readFileSync(join(s.worktreePath, 'queued.txt'), 'utf8')).toBe(
          'work committed while cleanup waits\n'
        )
      }
    } finally {
      unsubscribe()
      release.resolve()
      await removal
    }
  }
)

it('uses the explicit HTTP remote port and subpath for a cold offline review identity', async () => {
  const s = await createGiteaCleanupFixture(false, 2)
  git(s.repoPath, [
    'remote',
    'set-url',
    'origin',
    'https://forge.example:8443/gitea/team/project.git'
  ])
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://forge.example:8443/gitea')
  expect(
    (
      await getForgeProviderForRepository({
        repoPath: s.repoPath,
        executionHostId: 'local'
      })
    )?.id
  ).toBe('gitea')
  git(s.repoPath, ['merge', '-s', 'ours', '--no-ff', 'feature', '-m', 'land feature ancestry'])
  s.failProvider()
  const landed = await s.collect()
  expect(landed.input.git.merge?.hostedReview?.url).toBe(
    'https://forge.example:8443/gitea/team/project/pulls/99'
  )
  expect(landed.input.git.merge?.hostedReview?.state).toBeUndefined()
  expect(evaluateWorkspaceCleanup(landed.input, landed.policy, s.now)).toEqual({
    action: 'delete',
    reason: 'unchanged'
  })
  expect(await s.remove(landed)).toMatchObject({ outcome: 'removed' })
  expect(existsSync(s.worktreePath)).toBe(false)
})

it('keeps an unknown web route under an API override and retains an explicit URL for item holds', async () => {
  const s = await createGiteaCleanupFixture(false, 2)
  git(s.repoPath, ['merge', '-s', 'ours', '--no-ff', 'feature', '-m', 'land feature ancestry'])
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://api-proxy.example/api/v1')
  s.failProvider()
  const unknown = await s.collect()
  expect(unknown.input.git.merge?.headInDefaultBranch).toBe(true)
  expect(unknown.input.blockers).toContain('open-pr')
  expect(evaluateWorkspaceCleanup(unknown.input, unknown.policy, s.now).action).toBe('keep')
  s.store.setWorktreeMeta(s.target, {
    linkedItems: [{ provider: 'gitea', type: 'pr', number: 99, url: URL }]
  })
  const known = await s.collect()
  expect(evaluateWorkspaceCleanup(known.input, known.policy, s.now)).toEqual({
    action: 'delete',
    reason: 'unchanged'
  })
  await addActiveItem(s)
  expect((await s.collect()).input.blockers).toContain('bot-work-active')
  expect(await s.remove(known)).toMatchObject({ outcome: 'kept', keepCause: 'bot-work-active' })
  expect(existsSync(s.worktreePath)).toBe(true)
  expect(git(s.repoPath, ['rev-parse', 'refs/heads/feature'])).toBe(s.head)
})
