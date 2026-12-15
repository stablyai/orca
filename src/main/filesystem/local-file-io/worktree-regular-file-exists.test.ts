import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { registerWorktreeRootsForRepo } from '../../ipc/worktrees/removal/registered-worktree-roots-cache'
import { verifyWorktreeFile } from '../../ipc/filesystem/reads/verify-worktree-file'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { WORKTREE_META_PERSISTED_DEFAULTS } from '../../../shared/worktree/metadata/meta-persisted-defaults'

it('rejects a link into a sibling worktree even when both roots are authorized', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-edit-follow-'))
  try {
    const a = join(dir, 'a')
    const b = join(dir, 'b')
    await Promise.all([mkdir(a), mkdir(b)])
    await Promise.all([writeFile(join(a, 'demo.txt'), 'a'), writeFile(join(b, 'demo.txt'), 'b')])
    const link = join(a, 'linked')
    await symlink(b, link, process.platform === 'win32' ? 'junction' : 'dir')
    const repo = { id: 'a', path: a, displayName: 'a', badgeColor: '#000', addedAt: 0 }
    const store = partialRuntimeStore({ getRepos: () => [repo] })
    registerWorktreeRootsForRepo(store, repo, [a, b])
    const exists = (path: string) => verifyWorktreeFile(a, path, store)
    expect(await exists(join(a, 'demo.txt'))).toBe(true)
    expect(await exists(join(b, 'demo.txt'))).toBe(false)
    expect(await exists(join(link, 'demo.txt'))).toBe(false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('keeps a registered nested checkout separate even when addressed through a link', async () => {
  const a = await realpath(await mkdtemp(join(tmpdir(), 'orca-edit-nested-')))
  try {
    const b = join(a, '.worktrees', 'b')
    const alias = join(a, 'alias')
    await mkdir(b, { recursive: true })
    await symlink(b, alias, process.platform === 'win32' ? 'junction' : 'dir')
    const file = join(b, 'demo.txt')
    await writeFile(file, 'b')
    const repo = { id: 'a', path: a, displayName: 'a', badgeColor: '#000', addedAt: 0 }
    const store = partialRuntimeStore({ getRepos: () => [repo] })
    registerWorktreeRootsForRepo(store, repo, [a])
    expect(await verifyWorktreeFile(a, file, store)).toBe(true)
    expect(await verifyWorktreeFile(a, join(alias, 'demo.txt'), store)).toBe(true)
    registerWorktreeRootsForRepo(store, repo, [a, b])
    expect(await verifyWorktreeFile(b, file, store)).toBe(true)
    expect(await verifyWorktreeFile(a, file, store)).toBe(false)
    expect(await verifyWorktreeFile(a, join(alias, 'demo.txt'), store)).toBe(false)
    const back = join(b, 'back')
    await writeFile(join(a, 'demo.txt'), 'a')
    await symlink(a, back, process.platform === 'win32' ? 'junction' : 'dir')
    expect(await verifyWorktreeFile(a, join(back, 'demo.txt'), store)).toBe(false)
    expect(await verifyWorktreeFile(a, join(alias, 'back', 'demo.txt'), store)).toBe(false)
    const shortcut = join(a, 'shortcut')
    await symlink(back, shortcut, process.platform === 'win32' ? 'junction' : 'dir')
    expect(await verifyWorktreeFile(a, join(shortcut, 'demo.txt'), store)).toBe(false)
    if (process.platform !== 'win32') {
      const leaf = join(a, 'shortcut.txt')
      await symlink(join(back, 'demo.txt'), leaf)
      expect(await verifyWorktreeFile(a, leaf, store)).toBe(false)
      const direct = join(a, '.worktrees', 'direct.txt')
      await symlink('../demo.txt', direct)
      expect(await verifyWorktreeFile(a, direct, store)).toBe(true)
      const detour = join(a, '.worktrees', 'detour.txt')
      await symlink('b/../../demo.txt', detour)
      expect(await verifyWorktreeFile(a, detour, store)).toBe(false)
    }
    registerWorktreeRootsForRepo(store, repo, [a, alias])
    expect(await verifyWorktreeFile(a, file, store)).toBe(false)
    expect(await verifyWorktreeFile(alias, join(alias, 'demo.txt'), store)).toBe(true)
    expect(await verifyWorktreeFile(a, join(alias, 'back', 'demo.txt'), store)).toBe(false)
  } finally {
    await rm(a, { recursive: true, force: true })
  }
})

it('allows a local Task Folder and its declared Git member but not another nested checkout', async () => {
  const task = await realpath(await mkdtemp(join(tmpdir(), 'orca-edit-task-')))
  try {
    const member = join(task, 'member')
    const nested = join(member, 'other')
    await mkdir(nested, { recursive: true })
    for (const dir of [task, member, nested]) {
      await writeFile(join(dir, 'demo.txt'), 'fixture')
    }
    const repo = { id: 'repo', path: member, displayName: 'repo', badgeColor: '#000', addedAt: 0 }
    const store = partialRuntimeStore({
      getRepos: () => [repo],
      getAllWorktreeMeta: () => ({
        task: {
          ...WORKTREE_META_PERSISTED_DEFAULTS,
          displayName: 'task',
          comment: '',
          isUnread: false,
          sortOrder: 0,
          lastActivityAt: 0,
          taskFolderRoot: task,
          taskFolderMembers: [
            {
              memberId: 'member',
              displayName: 'member',
              kind: 'git',
              sourcePath: member,
              checkoutPath: member,
              relativePath: 'member'
            }
          ]
        }
      })
    })
    registerWorktreeRootsForRepo(store, repo, [member, nested])
    expect(await verifyWorktreeFile(task, join(task, 'demo.txt'), store)).toBe(true)
    expect(await verifyWorktreeFile(task, join(member, 'demo.txt'), store)).toBe(true)
    expect(await verifyWorktreeFile(task, join(nested, 'demo.txt'), store)).toBe(false)
  } finally {
    await rm(task, { recursive: true, force: true })
  }
})
