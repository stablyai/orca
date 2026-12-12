import { describe, expect, it } from 'vitest'
import { DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES } from '../../../ipc/runtime-client/desktop-renderer-runtime-capabilities'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { WEB_RUNTIME_CLIENT_CAPABILITIES } from '../../../../shared/remote-runtime/protocol/web-runtime-client-capabilities'
import {
  PULL_REQUEST_TAB_CAPABILITY,
  SOURCE_CONTROL_RUNTIME_CAPABILITIES
} from '../../../../shared/source-control/runtime/source-control-runtime-capabilities'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  createGitGraphFrameProjection,
  projectGitGraphLayout,
  readsPullRequestTab
} from './git-graph-layout-projection'

const WORKSPACE_KEY = 'ssh:box::repo-1::/srv/wt'
const PR_TAB_ID = `${WORKSPACE_KEY}::pull-request`

function makeLayoutWithPrTab(): PublishedWorkspaceLayout {
  return {
    worktreeId: WORKSPACE_KEY,
    tabs: [
      {
        id: 'term-1',
        kind: 'terminal',
        entityId: 'term-1',
        executionHostId: 'ssh:box',
        customTitle: null,
        color: null,
        createdAt: 100
      },
      {
        id: PR_TAB_ID,
        kind: 'pull-request',
        entityId: PR_TAB_ID,
        executionHostId: 'ssh:box',
        customTitle: null,
        color: null,
        createdAt: 200,
        editorView: {
          view: { mode: 'pull-request' },
          file: {
            worktreeId: WORKSPACE_KEY,
            filePath: PR_TAB_ID,
            relativePath: 'PR #482',
            language: 'plaintext'
          }
        }
      }
    ],
    editorFiles: [],
    browserTabs: [],
    groups: [
      { id: 'group-1', tabIds: ['term-1'] },
      { id: 'group-pr', tabIds: [PR_TAB_ID] }
    ],
    groupLayout: {
      type: 'split',
      direction: 'horizontal',
      ratio: 0.5,
      first: { type: 'leaf', groupId: 'group-1' },
      second: { type: 'leaf', groupId: 'group-pr' }
    }
  }
}

describe('pull-request tab capability and paired layout projection', () => {
  it('advertises PULL_REQUEST_TAB_CAPABILITY on servers and desktop/web clients, and rejects old clients', () => {
    expect(SOURCE_CONTROL_RUNTIME_CAPABILITIES).toContain(PULL_REQUEST_TAB_CAPABILITY)
    expect(readsPullRequestTab(DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES)).toBe(true)
    expect(readsPullRequestTab(ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES)).toBe(true)
    expect(readsPullRequestTab(WEB_RUNTIME_CLIENT_CAPABILITIES)).toBe(true)
    expect(readsPullRequestTab(undefined)).toBe(false)
    expect(readsPullRequestTab(['layout.git-graph-tab.v1'])).toBe(false)
  })

  it('projects pull-request tabs and empty split groups out for old clients while keeping them for capable clients', () => {
    const layout = makeLayoutWithPrTab()
    const projected = projectGitGraphLayout(layout, new Set(['pull-request']))
    expect(projected.tabs.map((tab) => tab.id)).toEqual(['term-1'])
    expect(projected.groups.map((group) => group.id)).toEqual(['group-1'])
    expect(projected.groupLayout).toEqual({ type: 'leaf', groupId: 'group-1' })

    const projectFrame = createGitGraphFrameProjection(new Set(['pull-request']))
    const snapshot = projectFrame({
      type: 'snapshot',
      subscriptionId: 'sub-1',
      seq: 1,
      workspaces: [{ key: WORKSPACE_KEY, layout }]
    })
    expect(snapshot.type).toBe('snapshot')
    if (snapshot.type === 'snapshot') {
      expect(snapshot.workspaces[0]?.layout.tabs.map((tab) => tab.id)).toEqual(['term-1'])
      expect(snapshot.workspaces[0]?.layout.groups.map((group) => group.id)).toEqual(['group-1'])
    }
  })
})
