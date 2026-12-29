import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { composeWorktreeId } from '#shared/worktree/id'
import {
  resolveWorktreeStartDirectory,
  resolveWorktreeStartDirectoryForId
} from './worktree-start-directory'

function makeRepo(overrides: Partial<Repo> = {}): Repo {
  return {
    id: 'repo',
    path: '/repo',
    displayName: 'repo',
    badgeColor: '#000000',
    addedAt: 0,
    ...overrides
  }
}

function makeMeta(overrides: Partial<WorktreeMeta> = {}): WorktreeMeta {
  return {
    displayName: 'wt',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    ...overrides
  }
}

describe('worktree start directory', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-start-dir-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  function writeStartDir(value: string): void {
    writeFileSync(join(root, 'orca.yaml'), `worktree:\n  startDir: ${JSON.stringify(value)}\n`)
  }

  it('resolves an existing directory inside the worktree', async () => {
    const start = join(root, 'game_core_cn')
    mkdirSync(start)
    writeStartDir('game_core_cn')

    await expect(resolveWorktreeStartDirectory(root)).resolves.toBe(start)
  })

  it('falls back when the configured target is missing, not a directory, or escapes', async () => {
    writeStartDir('missing')
    await expect(resolveWorktreeStartDirectory(root)).resolves.toBeUndefined()

    writeFileSync(join(root, 'file'), 'not a directory')
    writeStartDir('file')
    await expect(resolveWorktreeStartDirectory(root)).resolves.toBeUndefined()

    writeStartDir('../outside')
    await expect(resolveWorktreeStartDirectory(root)).resolves.toBeUndefined()
  })

  it.skipIf(process.platform === 'win32')(
    'allows a symlink inside the worktree and rejects one escaping it',
    async () => {
      const inside = join(root, 'real')
      mkdirSync(inside)
      symlinkSync(inside, join(root, 'inside-link'))
      writeStartDir('inside-link')
      await expect(resolveWorktreeStartDirectory(root)).resolves.toBe(join(root, 'inside-link'))

      const outside = mkdtempSync(join(tmpdir(), 'orca-start-dir-outside-'))
      try {
        symlinkSync(outside, join(root, 'escape-link'))
        writeStartDir('escape-link')
        await expect(resolveWorktreeStartDirectory(root)).resolves.toBeUndefined()
      } finally {
        rmSync(outside, { recursive: true, force: true })
      }
    }
  )

  it('skips remote hosts, folder repos and task-folder roots', async () => {
    const start = join(root, 'game_core_cn')
    mkdirSync(start)
    writeStartDir('game_core_cn')
    const worktreeId = composeWorktreeId('repo', root)
    const localStore = (): {
      getRepos: () => Repo[]
      peekWorktreeMetaForHost: () => WorktreeMeta | undefined
    } => ({
      getRepos: () => [makeRepo()],
      peekWorktreeMetaForHost: () => makeMeta()
    })

    await expect(
      resolveWorktreeStartDirectoryForId(localStore(), worktreeId, { connectionId: 'ssh:dev' })
    ).resolves.toBeUndefined()
    await expect(
      resolveWorktreeStartDirectoryForId(localStore(), worktreeId, { hostId: 'runtime:dev' })
    ).resolves.toBeUndefined()
    await expect(
      resolveWorktreeStartDirectoryForId(localStore(), worktreeId, { hostId: 'local' })
    ).resolves.toBe(start)
    await expect(
      resolveWorktreeStartDirectoryForId(
        {
          getRepos: () => [makeRepo()],
          peekWorktreeMetaForHost: () => makeMeta({ taskFolderRoot: join(root, 'task-root') })
        },
        worktreeId,
        { hostId: 'local' }
      )
    ).resolves.toBeUndefined()
    await expect(
      resolveWorktreeStartDirectoryForId(
        {
          getRepos: () => [makeRepo({ kind: 'folder' })],
          peekWorktreeMetaForHost: () => undefined
        },
        worktreeId,
        { hostId: 'local' }
      )
    ).resolves.toBeUndefined()
    await expect(
      resolveWorktreeStartDirectoryForId(
        {
          getRepos: () => [makeRepo({ executionHostId: 'runtime:dev' })],
          peekWorktreeMetaForHost: () => undefined
        },
        worktreeId,
        { hostId: 'local' }
      )
    ).resolves.toBeUndefined()
  })
})
