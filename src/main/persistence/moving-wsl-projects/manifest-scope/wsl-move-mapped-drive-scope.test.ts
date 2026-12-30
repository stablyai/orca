import { describe, expect, it } from 'vitest'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { Repo } from '../../../../shared/repository/repo-types'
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
