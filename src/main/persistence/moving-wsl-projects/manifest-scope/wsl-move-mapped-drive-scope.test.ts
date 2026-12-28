import { describe, expect, it } from 'vitest'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { Repo } from '#shared/repository/repo-types'
import { createUncToLinuxPathRewriter } from './wsl-move-path-rewriter'
import { collectWslMoveScope } from './wsl-move-scope'
import { rewriteOrcadMigrationWorktreeId } from '../../migrating-orcad-catalog/path-rewrite/orcad-migration-path-rewrite'

const W = { letter: 'W', share: '\\\\wsl.localhost\\Ubuntu' }

const repo = (id: string, path: string, extra: Partial<Repo> = {}): Repo => ({
  id,
  path,
  displayName: id,
  badgeColor: '#000',
  addedAt: 0,
  ...extra
})

const folder = (id: string, folderPath: string): FolderWorkspace => ({
  id,
  projectGroupId: 'group',
  name: id,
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
})

describe('collectWslMoveScope with mapped drives', () => {
  const state = {
    repos: [
      repo('app', 'W:\\home\\me\\App', { worktreeBasePath: 'trees' }),
      repo('drvfs', 'W:\\mnt\\c\\src\\site')
    ],
    folderWorkspaces: [folder('notes', 'W:\\home\\me\\Notes')],
    projectGroups: []
  }

  it('lists local projects of a drive that did not answer instead of dropping them', () => {
    expect(collectWslMoveScope(state, 'Ubuntu', { unverifiableLetters: ['W'] })).toEqual({
      repoIds: [],
      folderWorkspaceIds: [],
      refused: [
        { kind: 'repo', id: 'app', reason: 'mapped-drive-unverifiable' },
        { kind: 'repo', id: 'drvfs', reason: 'mapped-drive-unverifiable' },
        { kind: 'folder-workspace', id: 'notes', reason: 'mapped-drive-unverifiable' }
      ]
    })
  })
})

describe('the move path rewriter with mapped drives', () => {
  const rewriter = createUncToLinuxPathRewriter('Ubuntu', [W])

  it('rewrites W: worktree ids, paths and file URLs to Linux', () => {
    expect(rewriteOrcadMigrationWorktreeId('repoId::W:\\home\\me\\App', rewriter)).toBe(
      'repoId::/home/me/App'
    )
    expect(rewriter.path('W:\\home\\me\\App\\src', 'maybe-absolute')).toBe('/home/me/App/src')
    expect(rewriter.path('file:///W:/home/me/App/x.ts', 'url')).toBe('file:///home/me/App/x.ts')
  })

  it('gives a folded w:/ key back the case of the moved root holding it', () => {
    const roots = createUncToLinuxPathRewriter('Ubuntu', [W], { linuxRoots: ['/home/me/App'] })
    expect(roots.path('w:/home/me/app/src', 'absolute')).toBe('/home/me/App/src')
    expect(roots.path('W:\\home\\me\\App\\Src', 'absolute')).toBe('/home/me/App/Src')
  })

  it('leaves a path on an unmapped letter untouched', () => {
    expect(rewriter.path('X:\\home\\me\\App', 'absolute')).toBe('X:\\home\\me\\App')
    expect(rewriter.path('file:///X:/home/me', 'url')).toBe('file:///X:/home/me')
    expect(createUncToLinuxPathRewriter('Ubuntu').path('W:\\home\\me', 'absolute')).toBe(
      'W:\\home\\me'
    )
  })
})

describe('a project with folders outside the distro', () => {
  const APP = '\\\\wsl.localhost\\Ubuntu\\home\\me\\App'
  const refusedOf = (extra: Partial<Repo>, unverifiableLetters: string[] = [], path = APP) =>
    collectWslMoveScope(
      { repos: [repo('app', path, extra)], folderWorkspaces: [], projectGroups: [] },
      'Ubuntu',
      { unverifiableLetters }
    ).refused

  it('names them, and says where the host can open the project without them', () => {
    expect(
      refusedOf({
        worktreeBasePath: 'C:\\trees',
        externalWorktreeInboxBaselinePaths: ['D:\\wt\\one', `${APP}-two`],
        importedExternalWorktreePaths: ['D:\\wt\\one']
      })
    ).toEqual([
      {
        kind: 'repo',
        id: 'app',
        reason: 'mixed-locations',
        outsideFolders: { folders: ['D:\\wt\\one'] },
        hostPath: '/home/me/App'
      }
    ])
  })

  it('offers no second project when the Worktree location setting is all that is outside', () => {
    // Git for Windows makes a mapped-drive project's worktrees, so there the setting counts.
    const mappedDrives = [{ letter: 'W', share: '\\\\wsl.localhost\\Ubuntu' }]
    const app = repo('app', 'W:\\home\\me\\App', { worktreeBasePath: 'C:\\trees' })
    expect(
      collectWslMoveScope({ repos: [app], folderWorkspaces: [], projectGroups: [] }, 'Ubuntu', {
        mappedDrives
      }).refused
    ).toEqual([
      {
        kind: 'repo',
        id: 'app',
        reason: 'mixed-locations',
        outsideFolders: { worktreeLocation: 'C:\\trees', folders: [] }
      }
    ])
  })

  it('never calls a folder outside while its drive did not answer', () => {
    expect(refusedOf({ importedExternalWorktreePaths: ['W:\\wt'] }, ['W'])).toEqual([
      { kind: 'repo', id: 'app', reason: 'mapped-drive-unverifiable' }
    ])
  })

  // `windows-drive` promises a drive path to open at, so such a project would be left offline.
  it("doesn't call a project in the distro one on a Windows drive for a worktree there", () => {
    const app = {
      ...repo('app', '\\\\wsl.localhost\\Ubuntu\\home\\me\\app'),
      importedExternalWorktreePaths: ['\\\\wsl.localhost\\Ubuntu\\mnt\\c\\tree']
    }
    expect(
      collectWslMoveScope({ repos: [app], folderWorkspaces: [], projectGroups: [] }, 'Ubuntu')
        .refused
    ).toEqual([
      {
        kind: 'repo',
        id: 'app',
        reason: 'mixed-locations',
        outsideFolders: { folders: ['C:\\tree'] },
        hostPath: '/home/me/app'
      }
    ])
  })

  it('says a project on a Windows drive is there, whatever its other folders', () => {
    expect(
      refusedOf(
        { importedExternalWorktreePaths: ['C:\\wt'] },
        [],
        '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\app'
      )
    ).toEqual([{ kind: 'repo', id: 'app', reason: 'windows-drive' }])
  })
})
