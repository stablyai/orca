import { describe, expect, it, vi } from 'vitest'
import type { Project } from '../../../../../shared/project/project-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { AppState } from '@/store/types'
import { chatMoveSourceWslDistroFrom } from './native-chat-move-source-distro'

vi.mock('@/store/index', () => ({ useAppStore: { getState: () => ({ repos: [] }) } }))

const WSL = { wslAvailable: true, availableWslDistros: ['Ubuntu', 'Debian'] }

const repo: Repo = {
  id: 'repo-1',
  path: 'C:\\src\\app',
  displayName: 'app',
  badgeColor: '#000',
  addedAt: 1
}

function project(preference?: Project['localWindowsRuntimePreference']): Project {
  return {
    id: 'project-1',
    displayName: 'app',
    badgeColor: '#000',
    sourceRepoIds: ['repo-1'],
    createdAt: 1,
    updatedAt: 1,
    ...(preference ? { localWindowsRuntimePreference: preference } : {})
  }
}

function folder(id: string, folderPath: string): FolderWorkspace {
  return {
    id,
    projectGroupId: 'group-1',
    name: id,
    folderPath,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    createdAt: 1,
    updatedAt: 1
  }
}

function state(
  preference?: Project['localWindowsRuntimePreference']
): Parameters<typeof chatMoveSourceWslDistroFrom>[0] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader uses only localWindowsRuntimeDefault from settings.
  const settings = { localWindowsRuntimeDefault: { kind: 'windows-host' } } as AppState['settings']
  const folderWorkspaces = [
    folder('wsl-folder', '\\\\wsl.localhost\\Ubuntu\\home\\me\\notes'),
    folder('native-folder', 'C:\\notes')
  ]
  return { repos: [repo], projects: [project(preference)], settings, folderWorkspaces }
}

describe('chatMoveSourceWslDistroFrom', () => {
  it("reads a chat in a worktree by its project's WSL runtime", () => {
    const inputs = state({ kind: 'wsl', distro: 'Ubuntu' })
    expect(chatMoveSourceWslDistroFrom(inputs, 'repo-1::/wt', 'win32', WSL)).toBe('Ubuntu')
  })

  it('reads a chat in a native worktree as native', () => {
    expect(chatMoveSourceWslDistroFrom(state(), 'repo-1::/wt', 'win32', WSL)).toBeNull()
  })

  it("reads a chat in a folder by the folder's WSL path", () => {
    expect(chatMoveSourceWslDistroFrom(state(), 'folder:wsl-folder', 'win32', WSL)).toBe('Ubuntu')
    expect(chatMoveSourceWslDistroFrom(state(), 'folder:native-folder', 'win32', WSL)).toBeNull()
  })

  it('keeps an unknown distro apart from a native one', () => {
    expect(chatMoveSourceWslDistroFrom(state(), 'folder:gone', 'win32', WSL)).toBeUndefined()
    const repair = state({ kind: 'wsl', distro: 'Arch' })
    expect(chatMoveSourceWslDistroFrom(repair, 'repo-1::/wt', 'win32', WSL)).toBeUndefined()
  })
})
