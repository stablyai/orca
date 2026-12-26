import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  getDefaultPersistedState,
  getDefaultWorkspaceSession
} from '../../../shared/orca-profiles/constants'
import { Store } from '../loading-store/store'

it('loads a file an older build saved twice as one record holding both drafts (#28302)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-repeated-editor-files-'))
  try {
    const app = 'repo-a::/w/app'
    const file = {
      filePath: '/w/app/a.ts',
      relativePath: 'a.ts',
      worktreeId: app,
      language: 'typescript'
    }
    const store = new Store({
      dataFile: join(dir, 'data.json'),
      serializedState: JSON.stringify({
        ...getDefaultPersistedState(dir),
        repos: [
          {
            id: 'repo-a',
            path: '/w',
            displayName: 'a',
            badgeColor: '#fff',
            addedAt: 1,
            kind: 'git'
          }
        ],
        workspaceSession: {
          ...getDefaultWorkspaceSession(),
          openFilesByWorktree: {
            [app]: [
              { ...file, dirtyDraftContent: 'one' },
              { ...file, dirtyDraftContent: 'two' }
            ]
          }
        }
      })
    })
    expect(store.getWorkspaceSession().openFilesByWorktree?.[app]).toEqual([
      {
        ...file,
        dirtyDraftContent: 'one',
        strandedDrafts: [{ ...file, dirtyDraftContent: 'two' }]
      }
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
