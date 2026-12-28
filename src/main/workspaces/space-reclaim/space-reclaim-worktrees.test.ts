import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { findStrayWorkspaceFolders } from './space-reclaim-strays'
import { scanSpaceReclaimWorktrees, type SpaceReclaimStore } from './space-reclaim-worktrees'

const temps: string[] = []

afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('space reclaim known paths', () => {
  it('never offers a listed folder workspace under the workspace root as a stray', async () => {
    const root = mkdtempSync(join(tmpdir(), 'space-reclaim-known-'))
    temps.push(root)
    const folderPath = join(root, 'notes', 'draft')
    mkdirSync(folderPath, { recursive: true })
    const store = {
      getRepos: () => [],
      getFolderWorkspaces: () => [{ id: 'fw', folderPath } as FolderWorkspace],
      getSettings: () => ({}),
      getWorktreeMeta: () => undefined
    } as unknown as SpaceReclaimStore
    const scan = await scanSpaceReclaimWorktrees(store, 7, Date.now())
    expect(await findStrayWorkspaceFolders([root], scan.knownPaths)).toEqual([])
  })
})
