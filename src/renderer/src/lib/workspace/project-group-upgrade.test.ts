// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import type {
  BrowserPage,
  BrowserWorkspace
} from '#shared/browser/workspaces/browser-workspace-types'
import { useAppStore } from '@/store'
import { makeTabGroup, makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { buildWorktreeRenameState } from '@/store/slices/worktrees/session/worktree-identity-rename-state'
import { buildLocalFolderUpgradeRenameState } from '@/store/slices/worktrees/session/local-folder-upgrade-migration'

const initial = useAppStore.getState()
const OLD_ID = 'folder:ws-1'
const NEW_ID = 'repo-anchor::/projects/acme::workspace:ws-1'

const makeBrowser = (id: string): BrowserWorkspace => ({
  id,
  worktreeId: OLD_ID,
  url: 'https://example.com',
  title: id,
  loading: false,
  faviconUrl: null,
  canGoBack: false,
  canGoForward: false,
  loadError: null,
  createdAt: 100
})

const makePage = (id: string, workspaceId: string): BrowserPage => ({
  ...makeBrowser(id),
  workspaceId,
  convertedFrom: {
    kind: 'workspace-doc',
    docLocation: { kind: 'workspace-doc', worktreeId: OLD_ID, filePath: '/a/README.md' }
  }
})

const makeFile = (id: string, filePath: string) => ({
  id,
  filePath,
  relativePath: filePath.slice(1),
  worktreeId: OLD_ID,
  language: 'typescript',
  isDirty: false,
  mode: 'edit' as const
})

afterEach(() => {
  useAppStore.setState(initial, true)
})

describe('folder upgrade renderer state migration invariants', () => {
  it('rekeys folder activeWorkspaceKey and browser conversion origins in buildWorktreeRenameState', () => {
    const tab = makeUnifiedTab({
      id: 'agent-tab-1',
      worktreeId: OLD_ID,
      groupId: 'group-1',
      contentType: 'agent-session',
      entityId: 'session-agy-1',
      sortOrder: 0,
      createdAt: 100
    })
    useAppStore.setState({
      activeWorktreeId: OLD_ID,
      activeWorkspaceKey: OLD_ID,
      unifiedTabsByWorktree: { [OLD_ID]: [tab] },
      groupsByWorktree: {
        [OLD_ID]: [
          makeTabGroup({
            id: 'group-1',
            worktreeId: OLD_ID,
            tabOrder: [tab.id],
            activeTabId: tab.id
          })
        ]
      },
      activeGroupIdByWorktree: { [OLD_ID]: 'group-1' },
      browserTabsByWorktree: { [OLD_ID]: [makeBrowser('b-1')] },
      browserPagesByWorkspace: { 'b-1': [makePage('p-1', 'b-1')] }
    })

    const patch = buildWorktreeRenameState(useAppStore.getState(), OLD_ID, NEW_ID)
    expect(patch.activeWorktreeId).toBe(NEW_ID)
    expect(patch.activeWorkspaceKey).toBe(`worktree:${NEW_ID}`)
    expect(patch.unifiedTabsByWorktree?.[NEW_ID]?.map((t) => [t.id, t.worktreeId])).toEqual([
      ['agent-tab-1', NEW_ID]
    ])
    expect(patch.browserPagesByWorkspace?.['b-1']?.[0]?.convertedFrom).toEqual({
      kind: 'workspace-doc',
      docLocation: { kind: 'workspace-doc', worktreeId: NEW_ID, filePath: '/a/README.md' }
    })
  })

  it('keeps a sidebar state already saved under the new id during local folder upgrade', () => {
    useAppStore.setState({
      rightSidebarStateByWorktree: {
        [OLD_ID]: { open: false, tab: 'vault', width: 300 },
        [NEW_ID]: { open: true, tab: 'source-control', width: 420 }
      }
    })

    const patch = buildLocalFolderUpgradeRenameState(useAppStore.getState(), OLD_ID, NEW_ID)
    expect(patch.rightSidebarStateByWorktree).toBeUndefined()
  })

  it('keeps a newer sidebar state saved under the new id in the generic rename', () => {
    useAppStore.setState({
      rightSidebarStateByWorktree: {
        [OLD_ID]: { open: false, tab: 'vault', width: 300 },
        [NEW_ID]: { open: true, tab: 'source-control', width: 420 }
      }
    })

    const patch = buildWorktreeRenameState(useAppStore.getState(), OLD_ID, NEW_ID)
    expect(patch.rightSidebarStateByWorktree).toEqual({
      [NEW_ID]: { open: true, tab: 'source-control', width: 420 }
    })
  })

  it('partitions host twins without duplicate group ids, SSH file leaks, or pane-key sleeping leaks', () => {
    const localTab = makeUnifiedTab({
      id: 'local-browser-tab',
      worktreeId: OLD_ID,
      groupId: 'shared-group',
      executionHostId: 'local',
      contentType: 'browser',
      entityId: 'browser-local',
      sortOrder: 0,
      createdAt: 100
    })
    const remoteEditorTab = makeUnifiedTab({
      id: 'remote-editor-tab',
      worktreeId: OLD_ID,
      groupId: 'shared-group',
      executionHostId: 'ssh:remote-box',
      contentType: 'editor',
      entityId: 'file-remote-entity',
      sortOrder: 1,
      createdAt: 101
    })
    const remoteTerminalTab = makeUnifiedTab({
      id: 'remote-term-tab',
      worktreeId: OLD_ID,
      groupId: 'gR',
      executionHostId: 'runtime:env-1',
      contentType: 'terminal',
      entityId: 'remote-term-tab',
      sortOrder: 2,
      createdAt: 102
    })
    useAppStore.setState({
      activeWorktreeId: OLD_ID,
      activeWorkspaceKey: OLD_ID,
      activeWorkspaceExecutionHostId: 'ssh:remote-box',
      unifiedTabsByWorktree: { [OLD_ID]: [localTab, remoteEditorTab, remoteTerminalTab] },
      groupsByWorktree: {
        [OLD_ID]: [
          makeTabGroup({
            id: 'shared-group',
            worktreeId: OLD_ID,
            tabOrder: [localTab.id, remoteEditorTab.id],
            activeTabId: remoteEditorTab.id
          }),
          makeTabGroup({
            id: 'gR',
            worktreeId: OLD_ID,
            tabOrder: [remoteTerminalTab.id],
            activeTabId: remoteTerminalTab.id
          })
        ]
      },
      layoutByWorktree: {
        [OLD_ID]: {
          type: 'split',
          direction: 'horizontal',
          first: { type: 'leaf', groupId: 'shared-group' },
          second: { type: 'leaf', groupId: 'gR' },
          ratio: 0.5
        }
      },
      activeGroupIdByWorktree: { [OLD_ID]: 'gR' },
      browserTabsByWorktree: { [OLD_ID]: [makeBrowser('browser-local')] },
      browserPagesByWorkspace: { 'browser-local': [makePage('p-local', 'browser-local')] },
      recentlyClosedBrowserPagesByWorkspace: {
        'browser-local': [makePage('p-closed', 'browser-local')]
      },
      rightSidebarStateByWorktree: { [OLD_ID]: { open: false, tab: 'vault', width: 300 } },
      openFiles: [
        makeFile('file-local', '/a/local.ts'),
        makeFile('file-remote-entity', '/r/remote.ts')
      ],
      sleepingAgentSessionsByPaneKey: Object.fromEntries(
        [
          ['local-term-tab:11111111-1111-4111-8111-111111111111', 's-local'],
          ['remote-term-tab:22222222-2222-4222-8222-222222222222', 's-remote']
        ].map(([paneKey, id]) => [
          paneKey,
          {
            paneKey,
            worktreeId: OLD_ID,
            agent: 'claude' as const,
            providerSession: { key: 'session_id' as const, id },
            prompt: '',
            state: 'done' as const,
            capturedAt: 1,
            updatedAt: 1,
            connectionId: null
          }
        ])
      )
    })

    const patch = buildLocalFolderUpgradeRenameState(useAppStore.getState(), OLD_ID, NEW_ID)
    const localGroupId = patch.groupsByWorktree?.[NEW_ID]?.[0]?.id
    expect(localGroupId).toBe('shared-group:local')
    expect(patch.groupsByWorktree?.[OLD_ID]?.map((g) => g.id)).toEqual(['shared-group', 'gR'])
    expect(patch.unifiedTabsByWorktree?.[NEW_ID]?.[0]?.groupId).toBe('shared-group:local')
    expect(patch.layoutByWorktree?.[NEW_ID]).toEqual({
      type: 'leaf',
      groupId: 'shared-group:local'
    })
    expect(patch.activeGroupIdByWorktree?.[NEW_ID]).toBe('shared-group:local')
    expect(patch.activeGroupIdByWorktree?.[OLD_ID]).toBe('gR')
    expect(patch.activeWorktreeId).toBeUndefined()
    expect(patch.recentlyClosedBrowserPagesByWorkspace?.['browser-local']?.[0]?.worktreeId).toBe(
      NEW_ID
    )
    expect(patch.openFiles?.map((f) => [f.id, f.worktreeId])).toEqual([
      ['file-local', NEW_ID],
      ['file-remote-entity', OLD_ID]
    ])
    expect(
      patch.sleepingAgentSessionsByPaneKey?.['local-term-tab:11111111-1111-4111-8111-111111111111']
        ?.worktreeId
    ).toBe(NEW_ID)
    expect(
      patch.sleepingAgentSessionsByPaneKey?.['remote-term-tab:22222222-2222-4222-8222-222222222222']
        ?.worktreeId
    ).toBe(OLD_ID)
    expect(patch.rightSidebarStateByWorktree?.[NEW_ID]).toEqual({
      open: false,
      tab: 'vault',
      width: 300
    })
    expect(patch.rightSidebarStateByWorktree?.[OLD_ID]).toEqual({
      open: false,
      tab: 'vault',
      width: 300
    })
  })
})
