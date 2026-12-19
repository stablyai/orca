import { mkdir, mkdtemp, realpath, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { aiVaultSessionAt } from '../../../../shared/ai-vault/session-display/ai-vault-session-test-fixture'
import { resolveAiVaultSessionWorktreeDisplay } from '../../../../shared/ai-vault/session-display/ai-vault-session-worktree'
import { removeTempDirs } from '../../../../shared/testing/remove-temp-dirs.test-support'
import { getRepoMainWorktreeId } from '../../../../shared/worktree/id'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../orca-runtime'

it('recovers sessions after a checkout is moved and re-imported, including after reopening the profile', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-link-history-')))
  testState.dir = root
  onTestFinished(async () => {
    await closeTestStores()
    await removeTempDirs([root])
  })
  const former = join(root, 'old-app')
  const session = { ...aiVaultSessionAt(join(former, 'src')), agent: 'codex' as const }
  await gitExecFileAsync(['init', '--quiet', former], { cwd: root })
  const repo = makeRepo({ id: 'repo', path: join(root, 'new-app'), kind: 'git' })
  await rename(former, repo.path)
  const store = createStore()
  store.addRepo(repo)
  const runtime = new OrcaRuntimeService(store)
  const selector = `path:${repo.path}`
  const before = await runtime.showManagedWorktree(selector)
  const owner = (row: typeof before) =>
    resolveAiVaultSessionWorktreeDisplay({
      session,
      worktrees: [row],
      activeWorktreeId: row.id
    })
  expect(owner(before)?.status).toBe('unavailable')
  const live = join(root, 'existing')
  await mkdir(live)
  await expect(runtime.linkManagedWorktreeHistory(selector, live)).rejects.toThrow('still exists')
  const claimed = join(root, 'claimed')
  store.addRepo(makeRepo({ id: 'other', path: claimed, kind: 'git' }))
  await expect(runtime.linkManagedWorktreeHistory(selector, claimed)).rejects.toThrow(
    'already records'
  )
  await runtime.linkManagedWorktreeHistory(selector, former)
  await runtime.linkManagedWorktreeHistory(selector, former)
  await closeTestStores()

  const reopened = new OrcaRuntimeService(createStore())
  const after = await reopened.showManagedWorktree(selector)
  expect(after.priorWorktreeIds).toEqual([getRepoMainWorktreeId({ ...repo, path: former })])
  expect(owner(after)).toMatchObject({ status: 'current', worktreeId: before.id })
})
