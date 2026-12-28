import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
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
    const store: SpaceReclaimStore = {
      getRepos: () => [],
      getFolderWorkspaces: () => [
        {
          id: 'fw',
          projectGroupId: 'group',
          name: 'draft',
          folderPath,
          linkedTask: null,
          comment: '',
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 0,
          createdAt: 0,
          updatedAt: 0
        }
      ],
      getSettings: () => getDefaultSettings(root),
      getWorktreeMeta: () => undefined,
      getWorktreeMetaForHost: () => undefined
    }
    const scan = await scanSpaceReclaimWorktrees(store, 7, Date.now())
    expect(await findStrayWorkspaceFolders([root], scan.knownPaths)).toEqual([])
  })
})
