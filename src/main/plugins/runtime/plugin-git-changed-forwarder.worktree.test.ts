import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { readWorktreeList } from '../../git/worktrees/catalog/worktree-list-reader'
import { composeWorktreeId } from '../../../shared/worktree/id'
import type { RuntimeClientEvent } from '../../../shared/remote-runtime/session-graph/runtime-client-events'
import {
  createPluginGitChangedForwarder,
  PLUGIN_GIT_CHANGED_MERGE_MS
} from './plugin-git-changed-forwarder'

// The unscoped case with real repository data: a linked worktree on disk, its rows read by the
// same reader the workspace catalog lists from, and the ids composed by the same helper. Only the
// filesystem watcher's notification is injected — an unscoped `gitStatusChanged` is exactly what
// the producer emits for a HEAD or packed-refs move, and fs-event timing cannot be made
// deterministic in a test.

const roots: string[] = []
let repoPath = ''
let linkedPath = ''
let repoId = ''

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: join(tmpdir(), `orca-no-global-${process.pid}`),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Orca Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Orca Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
  }).trim()
}

beforeAll(async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-git-changed-')))
  roots.push(root)
  repoPath = join(root, 'app')
  linkedPath = join(root, 'app-wt', 'feature')
  repoId = `repo-${process.pid}`
  await mkdir(repoPath, { recursive: true })
  git(repoPath, ['init', '--quiet', '--initial-branch=main', '.'])
  await writeFile(join(repoPath, 'a.txt'), 'one\n')
  git(repoPath, ['add', 'a.txt'])
  git(repoPath, ['commit', '--quiet', '-m', 'first'])
  await mkdir(join(root, 'app-wt'), { recursive: true })
  git(repoPath, ['worktree', 'add', '--quiet', '-b', 'feature', linkedPath])
})

afterAll(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

/** The ids `repoWorktreeIds` answers for this repo: every listed checkout, the root included. */
async function catalogWorktreeIds(): Promise<string[]> {
  const worktrees = await readWorktreeList(repoPath)
  return worktrees.map((worktree) => composeWorktreeId(repoId, worktree.path))
}

describe('plugin git changed forwarder with a real linked worktree', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('TC-003-10 正常：未点名的 HEAD 移动通知根仓与链接工作树两个 workspace', async () => {
    const emitted: { event: string; payload: unknown }[] = []
    const listedIds = await catalogWorktreeIds()
    // The reader saw the linked checkout, so the catalog fallback has something real to name.
    expect(listedIds).toHaveLength(2)
    expect(listedIds).toContain(composeWorktreeId(repoId, await realpath(linkedPath)))

    const forwarder = createPluginGitChangedForwarder({
      events: {
        wantsEvent: () => true,
        emitEvent: (event, payload) => emitted.push({ event, payload })
      },
      resolveWorkspaceId: (worktreeId) => `identity:${worktreeId}`,
      resolveRepoWorktreeIds: () => listedIds
    })
    const change: RuntimeClientEvent = { type: 'gitStatusChanged', repoId }
    forwarder.forward(change)
    await vi.advanceTimersByTimeAsync(PLUGIN_GIT_CHANGED_MERGE_MS)

    expect(emitted.map((entry) => entry.payload)).toEqual(
      listedIds.map((worktreeId) => ({
        workspaceId: `identity:${worktreeId}`,
        repoId
      }))
    )
    forwarder.dispose()
  })

  it('TC-003-11 边界：读不到该仓库的列出清单时不发任何事件', async () => {
    const emitted: { event: string; payload: unknown }[] = []
    const forwarder = createPluginGitChangedForwarder({
      events: {
        wantsEvent: () => true,
        emitEvent: (event, payload) => emitted.push({ event, payload })
      },
      resolveWorkspaceId: (worktreeId) => `identity:${worktreeId}`,
      resolveRepoWorktreeIds: () => null
    })
    forwarder.forward({ type: 'gitStatusChanged', repoId })
    await vi.advanceTimersByTimeAsync(PLUGIN_GIT_CHANGED_MERGE_MS)

    expect(emitted).toEqual([])
    forwarder.dispose()
  })
})
