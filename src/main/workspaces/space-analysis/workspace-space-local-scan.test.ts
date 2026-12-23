import { spawnSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import { scanLocalWorkspaceSpaceWorktree } from './workspace-space-local-scan'

const MIB = 1024 * 1024
const fixtures: string[] = []

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

async function scanWithRealDu(root: string) {
  const repo: Repo = {
    id: 'repo',
    path: root,
    displayName: 'repo',
    badgeColor: '#000000',
    addedAt: 0
  }
  const worktree: Worktree = {
    id: `repo::${root}`,
    repoId: 'repo',
    path: root,
    head: 'HEAD',
    branch: 'main',
    isBare: false,
    isMainWorktree: true,
    displayName: 'repo',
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
  return scanLocalWorkspaceSpaceWorktree(repo, worktree, 0, du(['-d', '1', root]))
}

// du exits non-zero for unreadable folders but still prints the totals it measured.
function du(args: string[]): string {
  return spawnSync('du', ['-k', ...args], { encoding: 'utf8' }).stdout
}

async function topLevelSizes(root: string): Promise<Map<string, number>> {
  const row = await scanWithRealDu(root)
  return new Map(row.topLevelItems.map((item) => [item.name, item.sizeBytes]))
}

async function createRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-local-scan-'))
  fixtures.push(root)
  return root
}

describe.skipIf(process.platform === 'win32')('scanLocalWorkspaceSpaceWorktree with du', () => {
  it('counts a sparse top-level file by its allocated size', async () => {
    const root = await createRoot()
    const sparseFile = join(root, 'sparse.img')
    await writeFile(sparseFile, '')
    await truncate(sparseFile, 256 * MIB)

    const sizes = await topLevelSizes(root)

    expect(sizes.get('sparse.img')).toBeLessThan(MIB)
  })

  it("walks a top-level folder whose name du output cannot represent on du's basis", async () => {
    const root = await createRoot()
    const lineBreakFolder = join(root, 'line\nbreak')
    const nestedFolder = join(lineBreakFolder, 'nested')
    await mkdir(nestedFolder, { recursive: true })
    await writeFile(join(lineBreakFolder, 'payload'), Buffer.alloc(MIB, 1))
    await Promise.all(
      Array.from({ length: 50 }, (_, index) => writeFile(join(nestedFolder, `small-${index}`), 'x'))
    )
    const sparseFile = join(nestedFolder, 'sparse.img')
    await writeFile(sparseFile, '')
    await truncate(sparseFile, 256 * MIB)

    const sizes = await topLevelSizes(root)

    const duBytes = Number.parseInt(du(['-s', lineBreakFolder]), 10) * 1024
    expect(sizes.get('line\nbreak')).toBe(duBytes)
  })

  it.skipIf(process.getuid?.() === 0)(
    'reports entries skipped inside a walked top-level folder',
    async () => {
      const root = await createRoot()
      const lockedFolder = join(root, 'line\nbreak', 'locked')
      await mkdir(lockedFolder, { recursive: true })
      await chmod(lockedFolder, 0o000)
      try {
        const row = await scanWithRealDu(root)

        expect(row.skippedEntryCount).toBe(1)
      } finally {
        await chmod(lockedFolder, 0o700)
      }
    }
  )
})
