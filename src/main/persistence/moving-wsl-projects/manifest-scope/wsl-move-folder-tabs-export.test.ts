import { expect, it } from 'vitest'
import { getDefaultPersistedState } from '../../../../shared/orca-profiles/constants'
import { Store } from '../../loading-store/store'
import { exportWslMoveManifest } from './wsl-move-manifest-export'

const HOME = '\\\\wsl.localhost\\Ubuntu\\home\\dev'
const KEY = 'folder:notes'
const NOTE = `${HOME}\\notes\\note.txt`

it("moves a folder workspace's file tab and leaves its chat tab here", () => {
  const state = getDefaultPersistedState('/home/dev')
  const row = { groupId: 'g1', worktreeId: KEY, customLabel: null, color: null, createdAt: 0 }
  const store = new Store({
    serializedState: JSON.stringify({
      ...state,
      projectGroups: [
        {
          id: 'g',
          name: 'g',
          parentPath: HOME,
          parentGroupId: null,
          createdFrom: 'manual',
          tabOrder: 0,
          isCollapsed: false,
          color: null,
          createdAt: 0,
          updatedAt: 0
        }
      ],
      folderWorkspaces: [
        {
          id: 'notes',
          projectGroupId: 'g',
          name: 'Notes',
          folderPath: `${HOME}\\notes`,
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
      workspaceSession: {
        ...state.workspaceSession,
        openFilesByWorktree: {
          [KEY]: [
            {
              filePath: NOTE,
              relativePath: 'note.txt',
              worktreeId: KEY,
              language: 'plaintext'
            }
          ]
        },
        unifiedTabs: {
          [KEY]: [
            {
              ...row,
              id: 'file',
              entityId: NOTE,
              contentType: 'editor',
              label: 'note.txt',
              sortOrder: 0
            },
            {
              ...row,
              id: 'chat',
              entityId: 'session-1',
              contentType: 'agent-session',
              agentSessionAgent: 'claude',
              label: 'Claude Chat',
              sortOrder: 1
            }
          ]
        },
        tabGroups: {
          [KEY]: [{ id: 'g1', worktreeId: KEY, activeTabId: 'chat', tabOrder: ['file', 'chat'] }]
        },
        tabGroupLayouts: { [KEY]: { type: 'leaf', groupId: 'g1' } }
      }
    })
  })
  const { manifest, chatCount } = exportWslMoveManifest(store, {
    migrationId: 'm1',
    now: () => new Date(0),
    distro: 'Ubuntu',
    destinationEnvironmentId: 'wsl:Ubuntu',
    generation: 1,
    repoIds: [],
    folderWorkspaceIds: ['notes']
  })
  const moved = manifest.payload.dormantState?.workspaceSession
  expect(moved?.unifiedTabs?.[KEY]?.map(({ id }) => id)).toEqual(['file'])
  expect(chatCount).toBe(1)
})
