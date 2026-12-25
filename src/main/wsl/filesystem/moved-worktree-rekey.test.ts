import { describe, expect, it } from 'vitest'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import {
  repo,
  terminalTab,
  worktreeMeta,
  WSL_MOVER_DISTRO
} from '../../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
import {
  convertedFileViewPreferenceKey,
  convertedQuickOpenHistoryScope,
  wslDriveUncRendererKeys
} from '../../../shared/wsl-move/wsl-drive-unc-renderer-store-keys'
import { movedFolderPath } from '../../../shared/wsl-move/moved-folder-path'
import { rekeyMovedWorktrees } from './moved-worktree-rekey'

describe('rekeyMovedWorktrees', () => {
  const share = (path: string): string =>
    `\\\\wsl.localhost\\${WSL_MOVER_DISTRO}${path.replaceAll('/', '\\')}`
  const OLD = '/home/dev/app feature'
  const NEW = 'C:\\orca\\app\\feature 2'
  const oldId = `repo-a::${share(OLD)}`
  const newId = `repo-a::${NEW}`
  // Neighbours that only share a prefix, letters or the Linux path.
  const siblingId = `repo-a::${share('/home/dev/app feature-2')}`
  const otherCaseId = `repo-a::${share('/home/dev/App feature')}`
  const OTHER_URL = `file://wsl.localhost/${WSL_MOVER_DISTRO}/home/dev/app%20feature-2/x.html`
  const folder = {
    distro: WSL_MOVER_DISTRO,
    from: OLD,
    to: NEW,
    toInDistro: '/mnt/c/orca/app/feature 2'
  }
  const file = `${share(OLD)}\\src\\a.ts`
  const editorId = (owner: string, path: string): string =>
    `editor:${encodeURIComponent(owner)}:local:${encodeURIComponent(path)}`

  const profile = (): PersistedState => {
    const state = getDefaultPersistedState('/home/me')
    return {
      ...state,
      repos: [repo('repo-a', 'C:\\src\\app'), { ...repo('repo-ssh', OLD), connectionId: 'ssh-1' }],
      worktreeMeta: {
        [oldId]: worktreeMeta('feature'),
        [siblingId]: worktreeMeta('sibling'),
        [otherCaseId]: worktreeMeta('other case')
      },
      workspaceSession: {
        ...state.workspaceSession,
        activeWorktreeId: oldId,
        tabsByWorktree: {
          [oldId]: [
            terminalTab('tab-1', oldId, `${OLD}/src`, `${oldId}@@4f1c`),
            terminalTab('tab-2', oldId, `${share(OLD)}\\src`, null)
          ],
          [siblingId]: [terminalTab('tab-3', siblingId, OLD, null)]
        },
        openFilesByWorktree: {
          [oldId]: [
            {
              filePath: file,
              relativePath: 'src\\a.ts',
              worktreeId: oldId,
              language: 'typescript',
              dirtyDraftContent: `unsaved, names ${file}`
            }
          ]
        },
        activeFileIdByWorktree: { [oldId]: editorId(oldId, file) },
        browserUrlHistory: [
          `file://wsl.localhost/${WSL_MOVER_DISTRO}/home/dev/app%20feature/docs/a%23b.html#top`,
          OTHER_URL
        ].map((url) => ({ url, normalizedUrl: '', title: '', lastVisitedAt: 0, visitCount: 1 }))
      }
    }
  }

  it('moves every spelling of the folder, and only of that folder', () => {
    const { state, worktreeIds } = rekeyMovedWorktrees(profile(), {
      repoIds: ['repo-a'],
      folders: [folder]
    })
    expect([...worktreeIds]).toEqual([[oldId, newId]])
    const { workspaceSession: session } = state
    expect(session.activeWorktreeId).toBe(newId)
    expect(session.tabsByWorktree[newId]).toMatchObject([
      { ptyId: `${newId}@@4f1c`, worktreeId: newId, startupCwd: '/mnt/c/orca/app/feature 2/src' },
      { startupCwd: `${NEW}\\src` }
    ])
    expect(session.openFilesByWorktree?.[newId]).toMatchObject([
      { filePath: `${NEW}\\src\\a.ts`, dirtyDraftContent: `unsaved, names ${file}` }
    ])
    expect(session.activeFileIdByWorktree).toEqual({
      [newId]: editorId(newId, `${NEW}\\src\\a.ts`)
    })
    expect(session.browserUrlHistory?.map(({ url }) => url)).toEqual([
      'file:///C:/orca/app/feature%202/docs/a%23b.html#top',
      OTHER_URL
    ])
    expect(state.worktreeMeta[newId]).toMatchObject({
      displayName: 'feature',
      priorWorktreeIds: [oldId]
    })

    const before = profile()
    expect(state.repos).toEqual(before.repos)
    expect(Object.keys(state.worktreeMeta).toSorted()).toEqual(
      [newId, siblingId, otherCaseId].toSorted()
    )
    expect(session.tabsByWorktree[siblingId]).toEqual(
      before.workspaceSession.tabsByWorktree[siblingId]
    )
  })

  it('leaves the same folder of a repo it was not asked to move', () => {
    const before = profile()
    const { state, worktreeIds } = rekeyMovedWorktrees(before, {
      repoIds: ['repo-b'],
      folders: [folder]
    })
    expect(worktreeIds.size).toBe(0)
    expect(state.worktreeMeta).toEqual(before.worktreeMeta)
    expect(Object.keys(state.workspaceSession.tabsByWorktree)).toEqual([oldId, siblingId])
  })

  it('is the same when it runs again after a crash', () => {
    const scope = { repoIds: ['repo-a'], folders: [folder] }
    const once = rekeyMovedWorktrees(profile(), scope).state
    expect(rekeyMovedWorktrees(once, scope).state).toEqual(once)
  })

  it('moves the window-side keys of the folder', () => {
    const keys = wslDriveUncRendererKeys({
      distro: WSL_MOVER_DISTRO,
      worktreeIds: [[oldId, newId]],
      rootPaths: [],
      movedFolders: [folder]
    })
    const route = { executionHostId: 'local' }
    expect(
      convertedQuickOpenHistoryScope(
        JSON.stringify([route, oldId, `//wsl/${WSL_MOVER_DISTRO.toLowerCase()}${OLD}`]),
        keys
      )
    ).toBe(JSON.stringify([route, newId, 'c:/orca/app/feature 2']))
    expect(convertedFileViewPreferenceKey(JSON.stringify([oldId, 'local', null, file]), keys)).toBe(
      JSON.stringify([newId, 'local', null, `${NEW}\\src\\a.ts`])
    )
    expect(keys.path(share('/home/dev/app feature-2/x'))).toBeNull()
    expect(movedFolderPath(`//wsl/ubuntu${OLD}/Src`, folder)).toBe('c:/orca/app/feature 2/src')
    expect(keys.path(`${OLD}/x`)).toBeNull()
  })
})
