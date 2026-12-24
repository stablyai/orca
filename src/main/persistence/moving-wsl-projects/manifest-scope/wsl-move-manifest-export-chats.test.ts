import { expect, it } from 'vitest'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { emptyDormantPayload } from '../../migrating-orcad-catalog/source/dormancy/orcad-source-dormant-state'
import { exportWslMoveManifest } from './wsl-move-manifest-export'

const repo: Repo = {
  id: 'repo-1',
  path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo',
  displayName: 'repo',
  badgeColor: '#000',
  addedAt: 0
}
const KEY = `repo-1::${repo.path}`
const row = { groupId: 'g1', worktreeId: KEY, customLabel: null, color: null, createdAt: 0 }

const session: WorkspaceSessionState = {
  activeRepoId: null,
  activeWorktreeId: null,
  activeTabId: null,
  tabsByWorktree: {
    [KEY]: [
      {
        id: 'term',
        ptyId: null,
        worktreeId: KEY,
        title: 'Terminal 1',
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 0
      }
    ]
  },
  terminalLayoutsByTabId: {},
  unifiedTabs: {
    [KEY]: [
      {
        ...row,
        id: 'term',
        entityId: 'term',
        contentType: 'terminal',
        label: 'Terminal 1',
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
    [KEY]: [{ id: 'g1', worktreeId: KEY, activeTabId: 'chat', tabOrder: ['term', 'chat'] }]
  },
  tabGroupLayouts: { [KEY]: { type: 'leaf', groupId: 'g1' } }
}

const folder: FolderWorkspace = {
  id: 'notes',
  projectGroupId: 'g',
  name: 'Notes',
  folderPath: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\notes',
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
const folderSession: WorkspaceSessionState = JSON.parse(
  JSON.stringify(session).replaceAll(JSON.stringify(KEY).slice(1, -1), 'folder:notes')
)

it.each([
  ['project', session],
  ['folder workspace', folderSession]
])("leaves a %s's chat tabs out of the manifest and still counts them", (_kind, saved) => {
  const exported = exportWslMoveManifest(
    {
      getRepos: () => [repo],
      getFolderWorkspaces: () => [folder],
      getProjectGroups: () => [],
      inspectOrcadMigrationSourceDormantState: () => ({
        payload: { ...emptyDormantPayload(), workspaceSession: saved },
        blockedCounts: {
          'worktree-metadata': 0,
          'worktree-lineage': 0,
          'workspace-lineage': 0,
          'workspace-session': 0,
          automation: 0,
          'automation-run': 0,
          'sparse-preset': 0,
          'retired-worktree-name': 0,
          'mobile-tab-selection': 0,
          'ui-routing': 0,
          'saved-port-forward': 0
        },
        blockedSessionItems: [],
        runningAutomationItems: [],
        inFlightAutomations: { automations: 0, runs: 0, runIds: [] },
        leftBehindItems: [],
        automationsEnabledAtSource: []
      })
    },
    {
      migrationId: 'm1',
      now: () => new Date(0),
      distro: 'Ubuntu',
      destinationEnvironmentId: 'wsl:Ubuntu',
      generation: 1,
      repoIds: ['repo-1'],
      folderWorkspaceIds: ['notes']
    }
  )

  const moved = exported.manifest.payload.dormantState?.workspaceSession
  expect(
    Object.values(moved?.unifiedTabs ?? {})
      .flat()
      .map(({ id }) => id)
  ).toEqual(['term'])
  expect(Object.values(moved?.tabGroups ?? {}).flat()).toMatchObject([
    { activeTabId: 'term', tabOrder: ['term'] }
  ])
  expect(exported.chatCount).toBe(1)
})
