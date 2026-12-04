import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../shared/window-ownership/window-claims'
import { projectWindowSessionForRead } from './window-view-session-read-projection'

describe('projectWindowSessionForRead', () => {
  it('projects session:get reads to only the requesting window’s owned workspaces and tabs', () => {
    const wsMain = 'repo-b::/main'
    const wsProject = 'repo-a::/proj'
    const owners = new Map([
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, wsMain), MAIN_WINDOW_KEY],
      [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, wsProject), 'win-project']
    ])
    const ownerOf = (ws: ReturnType<typeof workspaceIdentityOf>): string =>
      owners.get(ws) ?? MAIN_WINDOW_KEY

    const stored = {
      activeRepoId: 'repo-b',
      activeWorktreeId: wsMain,
      activeTabId: 'tab-main',
      tabsByWorktree: {
        [wsMain]: [
          {
            id: 'tab-main',
            ptyId: 'pty-main',
            worktreeId: wsMain,
            title: 'Terminal',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ],
        [wsProject]: [
          {
            id: 'tab-proj',
            ptyId: 'pty-proj',
            worktreeId: wsProject,
            title: 'Terminal',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 2
          }
        ]
      },
      terminalLayoutsByTabId: {
        'tab-main': { root: null, activeLeafId: null, expandedLeafId: null },
        'tab-proj': { root: null, activeLeafId: null, expandedLeafId: null }
      },
      openFilesByWorktree: {
        [wsMain]: [
          {
            filePath: '/main/README.md',
            relativePath: 'README.md',
            worktreeId: wsMain,
            language: 'markdown'
          }
        ],
        [wsProject]: [
          {
            filePath: '/proj/README.md',
            relativePath: 'README.md',
            worktreeId: wsProject,
            language: 'markdown'
          }
        ]
      }
    }

    const forMain = projectWindowSessionForRead(stored, null, MAIN_WINDOW_KEY, ownerOf, true)
    expect(Object.keys(forMain.tabsByWorktree)).toEqual([wsMain])
    expect(Object.keys(forMain.terminalLayoutsByTabId)).toEqual(['tab-main'])
    expect(Object.keys(forMain.openFilesByWorktree ?? {})).toEqual([wsMain])

    const forProject = projectWindowSessionForRead(stored, null, 'win-project', ownerOf, true)
    expect(Object.keys(forProject.tabsByWorktree)).toEqual([wsProject])
    expect(Object.keys(forProject.terminalLayoutsByTabId)).toEqual(['tab-proj'])
    expect(Object.keys(forProject.openFilesByWorktree ?? {})).toEqual([wsProject])
    expect(forProject.activeWorktreeId).toBeNull()
  })
})
