import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../shared/window-ownership/window-claims'
import { editorFileKey } from '../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type { LoadedWorkspaceLayoutRead } from '../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { WorkspaceLayout } from '../../../shared/workspace-layout/workspace-layout-model'
import { RemoteServerLayoutCache } from '../workspace-layout/remote-server-layout-cache'
import { buildRemoteWorkspaceTabOverview } from '../workspace-layout/remote-server-layout-ownership-port'
import { buildWorkspaceTabOverview } from './window-hidden-tabs-overview'

const WS_KEY = 'repo::/work/app'

function makePartition(
  workspace: WorkspaceLayout,
  dirtyDrafts: Record<string, string> = {}
): LoadedWorkspaceLayoutRead {
  return {
    layout: {
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaces: { [WS_KEY]: workspace }
    },
    desktopView: {
      activeRepoId: null,
      activeWorktreeId: null,
      activeTabId: null,
      groups: {},
      lastFocusedAt: {},
      panes: {},
      editorDrafts: Object.keys(dirtyDrafts).length
        ? {
            [WS_KEY]: Object.fromEntries(
              Object.entries(dirtyDrafts).map(([key, content]) => [
                key,
                { dirtyDraftContent: content }
              ])
            )
          }
        : {}
    },
    facts: {
      tabLabels: {},
      terminalRows: {},
      scrollback: {},
      browserTabs: {}
    }
  }
}

describe('window-hidden-tabs-overview dirty state (row 81)', () => {
  it('populates real dirty state from saved drafts and prefers live per-window reports when present', () => {
    const dirtyFile = {
      filePath: '/work/app/dirty.ts',
      relativePath: 'dirty.ts',
      language: 'typescript'
    }
    const cleanFile = {
      filePath: '/work/app/clean.ts',
      relativePath: 'clean.ts',
      language: 'typescript'
    }
    const workspace: WorkspaceLayout = {
      worktreeId: WS_KEY,
      groups: [{ id: 'g-popout', tabOrder: ['tab-dirty', 'tab-clean', 'tab-diff', 'tab-term'] }],
      tabs: [
        {
          id: 'tab-dirty',
          entityId: '/work/app/dirty.ts',
          kind: 'editor',
          createdAt: 1,
          customTitle: null,
          color: null
        },
        {
          id: 'tab-clean',
          entityId: '/work/app/clean.ts',
          kind: 'editor',
          createdAt: 2,
          customTitle: null,
          color: null
        },
        {
          id: 'tab-diff',
          entityId: 'diff:/work/app/clean.ts',
          kind: 'diff',
          createdAt: 3,
          customTitle: null,
          color: null
        },
        {
          id: 'tab-term',
          entityId: 'term-1',
          kind: 'terminal',
          createdAt: 4,
          customTitle: null,
          color: null,
          terminal: {},
          panes: { root: null }
        }
      ],
      editorFiles: [dirtyFile, cleanFile],
      editorViews: {
        'tab-diff': {
          view: { mode: 'diff', diffSource: 'unstaged' },
          file: cleanFile
        }
      }
    }
    const ws = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WS_KEY)
    const partition = makePartition(workspace, {
      [editorFileKey(dirtyFile)]: 'unsaved edit'
    })

    // Without live reports: saved editorDrafts mark dirty.ts dirty, clean.ts clean, diff unknown.
    const fromSaved = buildWorkspaceTabOverview(ws, partition)
    expect(fromSaved.find((entry) => entry.tabId === 'tab-dirty')?.isDirty).toBe(true)
    expect(fromSaved.find((entry) => entry.tabId === 'tab-clean')?.isDirty).toBe(false)
    expect(fromSaved.find((entry) => entry.tabId === 'tab-diff')?.isDirty).toBeUndefined()

    // With live window report: overrides saved drafts (e.g. dirty.ts was saved, clean.ts & diff edited).
    const fromLive = buildWorkspaceTabOverview(ws, partition, {
      reportedEditorFilesForGroup: (groupId) =>
        groupId === 'g-popout'
          ? {
              '/work/app/clean.ts': { isDirty: true },
              'diff:/work/app/clean.ts': { isDirty: true }
            }
          : undefined
    })
    expect(fromLive.find((entry) => entry.tabId === 'tab-dirty')?.isDirty).toBe(false)
    expect(fromLive.find((entry) => entry.tabId === 'tab-clean')?.isDirty).toBe(true)
    expect(fromLive.find((entry) => entry.tabId === 'tab-diff')?.isDirty).toBe(true)
  })

  it('populates real dirty state for pure-client remote workspaces from desktop overlay drafts', () => {
    const cache = new RemoteServerLayoutCache('env-remote')
    cache.applyFrame({
      type: 'snapshot',
      epoch: 'e1',
      seq: 1,
      workspaces: [
        {
          key: WS_KEY,
          layout: {
            worktreeId: WS_KEY,
            groups: [{ id: 'g-remote', tabIds: ['tab-a', 'tab-b'] }],
            tabs: [
              {
                id: 'tab-a',
                entityId: '/work/app/a.ts',
                executionHostId: LOCAL_EXECUTION_HOST_ID,
                kind: 'editor',
                createdAt: 1,
                customTitle: null,
                color: null
              },
              {
                id: 'tab-b',
                entityId: '/work/app/b.ts',
                executionHostId: LOCAL_EXECUTION_HOST_ID,
                kind: 'editor',
                createdAt: 2,
                customTitle: null,
                color: null
              }
            ],
            editorFiles: [
              { filePath: '/work/app/a.ts', relativePath: 'a.ts', language: 'typescript' },
              { filePath: '/work/app/b.ts', relativePath: 'b.ts', language: 'typescript' }
            ],
            browserTabs: []
          }
        }
      ]
    })

    const ws = workspaceIdentityOf('runtime:env-remote', WS_KEY)
    const entries = buildRemoteWorkspaceTabOverview(ws, cache, {
      openFilesWithDrafts: {
        [WS_KEY]: [
          {
            filePath: '/work/app/a.ts',
            relativePath: 'a.ts',
            worktreeId: WS_KEY,
            language: 'typescript',
            runtimeEnvironmentId: 'env-remote',
            dirtyDraftContent: 'unsaved remote draft'
          }
        ]
      }
    })

    expect(entries.find((entry) => entry.tabId === 'tab-a')?.isDirty).toBe(true)
    expect(entries.find((entry) => entry.tabId === 'tab-b')?.isDirty).toBe(false)
  })
})
