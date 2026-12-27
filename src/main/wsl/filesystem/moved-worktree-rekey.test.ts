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
import { movedFolderPath, movedFolderUrl } from '../../../shared/wsl-move/moved-folder-path'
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
  const folder = { from: OLD, to: NEW, toInDistro: '/mnt/c/orca/app/feature 2' }
  const folders = { distro: WSL_MOVER_DISTRO, moved: [folder], stayed: [] }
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
      folders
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
      folders
    })
    expect(worktreeIds.size).toBe(0)
    expect(state.worktreeMeta).toEqual(before.worktreeMeta)
    expect(Object.keys(state.workspaceSession.tabsByWorktree)).toEqual([oldId, siblingId])
  })

  describe('with a worktree inside the folder', () => {
    const INNER = `${OLD}/.claude/worktrees/n`
    const innerId = `repo-a::${share(INNER)}`
    const innerFile = `${share(INNER)}\\b.ts`
    const innerUrl = `file://wsl.localhost/${WSL_MOVER_DISTRO}/home/dev/app%20feature/.claude/worktrees/n/x.html`
    const nested = (): PersistedState => {
      const state = getDefaultPersistedState('/home/me')
      return {
        ...state,
        repos: [repo('repo-a', 'C:\\src\\app')],
        worktreeMeta: { [oldId]: worktreeMeta('outer'), [innerId]: worktreeMeta('inner') },
        workspaceSession: {
          ...state.workspaceSession,
          tabsByWorktree: {
            [oldId]: [terminalTab('tab-1', oldId, `${INNER}/src`, null)],
            [innerId]: [terminalTab('tab-2', innerId, `${INNER}/src`, `${innerId}@@4f1c`)]
          },
          openFilesByWorktree: {
            [innerId]: [
              {
                filePath: innerFile,
                relativePath: 'b.ts',
                worktreeId: innerId,
                language: 'typescript',
                dirtyDraftContent: 'unsaved'
              }
            ]
          },
          activeFileIdByWorktree: { [innerId]: editorId(innerId, innerFile) },
          browserUrlHistory: [
            { url: innerUrl, normalizedUrl: '', title: '', lastVisitedAt: 0, visitCount: 1 }
          ]
        }
      }
    }

    const inner = { from: INNER, to: 'C:\\orca\\app\\n', toInDistro: '/mnt/c/orca/app/n' }

    it('moves only the inner one while the outer one stays', () => {
      const { worktreeIds } = rekeyMovedWorktrees(nested(), {
        repoIds: ['repo-a'],
        folders: { ...folders, moved: [inner], stayed: [OLD] }
      })
      expect([...worktreeIds]).toEqual([[innerId, `repo-a::${inner.to}`]])
      expect(movedFolderPath(innerFile, { ...folders, moved: [inner], stayed: [OLD] })).toBe(
        `${inner.to}\\b.ts`
      )
    })

    it('leaves the one that stayed as it was', () => {
      const before = nested()
      const { state, worktreeIds } = rekeyMovedWorktrees(before, {
        repoIds: ['repo-a'],
        folders: { ...folders, stayed: [INNER] }
      })
      expect([...worktreeIds]).toEqual([[oldId, newId]])
      const { workspaceSession: session } = state
      expect(session.tabsByWorktree[newId]).toMatchObject([{ startupCwd: `${INNER}/src` }])
      expect({
        ...session,
        tabsByWorktree: { [innerId]: session.tabsByWorktree[innerId] }
      }).toEqual({
        ...before.workspaceSession,
        tabsByWorktree: { [innerId]: before.workspaceSession.tabsByWorktree[innerId] }
      })
    })

    it('never gives it the id of a folder that has not moved, even when it is not listed', () => {
      const { worktreeIds } = rekeyMovedWorktrees(nested(), { repoIds: ['repo-a'], folders })
      expect([...worktreeIds]).toEqual([[oldId, newId]])
    })

    it.each(['first', 'last'])('sends each to its own folder, the outer one %s', (order) => {
      const moved = order === 'first' ? [folder, inner] : [inner, folder]
      const { state } = rekeyMovedWorktrees(nested(), {
        repoIds: ['repo-a'],
        folders: { ...folders, moved }
      })
      const id = `repo-a::${inner.to}`
      const { workspaceSession: session } = state
      expect(session.tabsByWorktree[id]).toMatchObject([
        { ptyId: `${id}@@4f1c`, startupCwd: `${inner.toInDistro}/src` }
      ])
      expect(session.openFilesByWorktree?.[id]).toMatchObject([
        { filePath: `${inner.to}\\b.ts`, dirtyDraftContent: 'unsaved' }
      ])
      expect(session.browserUrlHistory?.[0].url).toBe('file:///C:/orca/app/n/x.html')
    })
  })

  it('leaves the same Linux path in another distro', () => {
    expect(movedFolderPath(`//wsl/debian${OLD}/x`, folders)).toBeNull()
    expect(
      movedFolderPath(`\\\\wsl.localhost\\Debian${OLD.replaceAll('/', '\\')}`, folders)
    ).toBeNull()
    expect(
      movedFolderUrl('file://wsl.localhost/Debian/home/dev/app%20feature/x', folders)
    ).toBeNull()
  })

  it('is the same when it runs again after a crash', () => {
    const scope = { repoIds: ['repo-a'], folders }
    const once = rekeyMovedWorktrees(profile(), scope).state
    expect(rekeyMovedWorktrees(once, scope).state).toEqual(once)
  })

  it('moves the window-side keys of the folder', () => {
    const keys = wslDriveUncRendererKeys({
      distro: WSL_MOVER_DISTRO,
      worktreeIds: [[oldId, newId]],
      rootPaths: [],
      movedFolders: folders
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
    expect(movedFolderPath(`//wsl/ubuntu${OLD}/Src`, folders)).toBe('c:/orca/app/feature 2/src')
    expect(keys.path(`${OLD}/x`)).toBeNull()
  })
})
