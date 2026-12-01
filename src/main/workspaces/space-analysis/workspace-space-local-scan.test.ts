import { execFileSync } from 'node:child_process'
import { link, lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import { scanLocalWorkspaceSpaceWorktree } from './workspace-space-local-scan'

it.skipIf(process.platform === 'win32')(
  'counts a hard-linked inode once when an ambiguous du listing falls back to a filesystem walk',
  async () => {
    const path = await mkdtemp(join(tmpdir(), 'orca-storage-'))
    try {
      const first = join(path, 'line\nbreak')
      const second = join(path, 'another')
      await mkdir(first)
      await mkdir(second)
      const source = join(first, 'payload')
      await writeFile(source, Buffer.alloc(1024 * 1024, 1))
      await link(source, join(second, 'alias'))
      await writeFile(join(second, 'independent'), Buffer.alloc(1024 * 1024, 1))
      const repo: Repo = { id: 'repo', displayName: 'repo', path, badgeColor: '', addedAt: 0 }
      const worktree: Worktree = {
        id: `repo::${path}`,
        repoId: 'repo',
        path,
        head: '',
        branch: '',
        isBare: false,
        isMainWorktree: false,
        displayName: 'worktree',
        comment: '',
        linkedIssue: null,
        linkedPR: null,
        linkedLinearIssue: null,
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 0
      }
      const du = execFileSync('du', ['-k', '-d', '1', path], { encoding: 'utf8' })
      const scan = await scanLocalWorkspaceSpaceWorktree(repo, worktree, 0, du)
      const blocks = async (entry: string) => (await lstat(entry)).blocks * 512
      const data = (await blocks(source)) + (await blocks(join(second, 'independent')))
      const directories = (await blocks(first)) + (await blocks(second))
      expect(scan.topLevelItems.reduce((total, item) => total + item.sizeBytes, 0)).toBe(
        data + directories
      )
      expect(scan.sizeBytes).toBe(data + directories + (await blocks(path)))
    } finally {
      await rm(path, { recursive: true, force: true })
    }
  }
)
