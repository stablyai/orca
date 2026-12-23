import { expect, it } from 'vitest'
import { createGitGraphFrameProjection } from './git-graph-layout-projection'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'

it('hides scoped placements from legacy snapshots and deltas without hiding ordinary siblings', () => {
  const scope = {
    version: 1 as const,
    workspaceId: 'w',
    workspaceRoot: '/w',
    executionHostId: 'local',
    runtimeEnvironmentId: null,
    relativePath: 'a.md',
    canonicalRoot: '/w',
    canonicalPath: '/w/a.md',
    generation: 'g'
  }
  const file = { filePath: '/w/a.md', relativePath: 'a.md', language: 'markdown' }
  const ordinary = {
    id: 'ordinary',
    kind: 'editor' as const,
    entityId: 'file',
    executionHostId: 'local' as const,
    createdAt: 1,
    customTitle: null,
    color: null,
    editorView: { file, view: { mode: 'markdown-preview' as const } }
  }
  const scoped = {
    ...ordinary,
    id: 'scoped',
    editorView: { file, view: { mode: 'markdown-preview' as const, markdownDropReadScope: scope } }
  }
  const layout: PublishedWorkspaceLayout = {
    worktreeId: 'w',
    tabs: [ordinary, scoped],
    groups: [{ id: 'g', tabIds: ['ordinary', 'scoped'] }],
    editorFiles: [],
    browserTabs: []
  }
  const project = createGitGraphFrameProjection(new Set(), true)
  const snapshot = project({ type: 'snapshot', workspaces: [{ key: 'w', layout }], seq: 1 })
  expect(
    snapshot.type === 'snapshot' && snapshot.workspaces[0]?.layout.tabs.map((t) => t.id)
  ).toEqual(['ordinary'])
  const delta = project({
    type: 'records',
    epoch: 'e',
    seq: 2,
    workspaces: [
      {
        key: 'w',
        change: 'records',
        tabs: { set: [{ ...scoped, editorView: ordinary.editorView }] }
      }
    ]
  })
  expect(
    delta.type === 'records' &&
      delta.workspaces[0]?.change === 'records' &&
      delta.workspaces[0].tabs?.set?.map((t) => t.id)
  ).toEqual(['scoped'])
  const replacement = project({
    type: 'records',
    epoch: 'e',
    seq: 3,
    workspaces: [
      {
        key: 'w',
        change: 'records',
        tabs: { set: [scoped] }
      }
    ]
  })
  expect(
    replacement.type === 'records' &&
      replacement.workspaces[0]?.change === 'records' &&
      replacement.workspaces[0].tabs?.removed
  ).toEqual(['scoped'])
})
