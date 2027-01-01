import { expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { LayoutEditorView } from '#shared/workspace-layout/editor-tabs/layout-editor-view'
import { loadWorkspaceLayoutWithoutReport } from '#shared/workspace-layout/persistence/workspace-layout-load'
import {
  addWorkspace,
  emptySession,
  GIT_KEY
} from '#shared/workspace-layout/persistence/workspace-layout-session.test-fixture'
import {
  runtimeLayoutLoadContext,
  WorkspaceLayoutProjection,
  type ProjectionStore
} from './workspace-layout-projection'

const diffView: LayoutEditorView = {
  view: { mode: 'diff', diffSource: 'unstaged' },
  file: { filePath: '/repo/app.ts', relativePath: 'app.ts', language: 'typescript' }
}

it('drops a saved diff tab without a view beside the live tab of the same diff', () => {
  const session = addWorkspace(emptySession(), GIT_KEY, [
    {
      id: 'g',
      activeTabId: 'live',
      tabs: [
        { id: 'stale', kind: 'diff', entityId: 'diff::app.ts' },
        { id: 'live', kind: 'diff', entityId: 'diff::app.ts' }
      ]
    }
  ])
  const store: ProjectionStore = {
    getWorkspaceSession: () => session,
    getWorkspaceSessionHostIds: () => [LOCAL_EXECUTION_HOST_ID],
    getAllWorkspaceSessionPartitionIds: () => [LOCAL_EXECUTION_HOST_ID],
    getHeldLayouts: () => ({ [GIT_KEY]: { views: { live: diffView } } })
  }
  const overlaid = new WorkspaceLayoutProjection({
    store: () => store,
    homeHostId: () => LOCAL_EXECUTION_HOST_ID
  }).loaded(LOCAL_EXECUTION_HOST_ID, true)
  const fullLoad = loadWorkspaceLayoutWithoutReport(
    LOCAL_EXECUTION_HOST_ID,
    session,
    runtimeLayoutLoadContext(store, LOCAL_EXECUTION_HOST_ID)
  )

  for (const loaded of [overlaid, fullLoad]) {
    const workspace = loaded?.layout.workspaces[GIT_KEY]
    expect(workspace?.tabs.map((tab) => tab.id)).toEqual(['live'])
    expect(workspace?.groups.map((group) => group.tabOrder)).toEqual([['live']])
    expect(loaded?.desktopView.groups[GIT_KEY]?.g).toMatchObject({ activeTabId: 'live' })
  }
})
