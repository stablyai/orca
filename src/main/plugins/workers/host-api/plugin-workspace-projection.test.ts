import { describe, expect, it } from 'vitest'
import {
  pluginWorkspaceTerminal,
  projectPluginWorkspaceAgents,
  projectPluginWorkspaceContext
} from './plugin-workspace-projection'
import { pluginRuntimeWorkspaceId } from './plugin-runtime-workspace-id'

const restored = {
  handle: 'term_restored',
  title: 'claude',
  tabId: 'pty:p1',
  leafId: 'pty:p1',
  recordedPaneKey: 'tab1:leaf1'
}
const row = {
  paneKey: 'tab1:leaf1',
  worktreeId: 'wt1',
  terminalHandle: 'term_before_restart',
  state: 'done' as const,
  stateStartedAt: 1
}

describe('projectPluginWorkspaceAgents', () => {
  it('names an unshown restored terminal by its recorded pane, unless a shown terminal holds it or another restored one claims it', () => {
    const terminalIds = (terminals: (typeof restored)[]) =>
      projectPluginWorkspaceAgents('wt1', terminals.map(pluginWorkspaceTerminal), [row]).map(
        (agent) => agent.terminalId
      )

    expect(terminalIds([restored])).toEqual(['term_restored'])
    expect(
      terminalIds([restored, { ...restored, handle: 'term_shown', tabId: 'tab1', leafId: 'leaf1' }])
    ).toEqual(['term_shown'])
    expect(terminalIds([restored, { ...restored, handle: 'term_other' }])).toEqual([null])
  })
})

describe('projectPluginWorkspaceContext workspace id', () => {
  const context = { worktreeId: 'repo::/srv/wt', branch: 'main', displayName: 'wt' }

  it('gives a paired server workspace its runtime: id, and any other the plain id', () => {
    expect(
      projectPluginWorkspaceContext({ ...context, runtimeEnvironmentId: 'env 1' }, [])?.workspaceId
    ).toBe(pluginRuntimeWorkspaceId('env 1', 'repo::/srv/wt'))
    expect(projectPluginWorkspaceContext(context, [])?.workspaceId).toBe('repo::/srv/wt')
  })

  it('gives a WSL host workspace its listed runtime: id, not the raw repo::path id', () => {
    const rawId = 'repo-uuid::/home/me/proj'
    const wslContext = { worktreeId: rawId, branch: 'main', displayName: 'proj' }
    const workspaceId = projectPluginWorkspaceContext(
      { ...wslContext, runtimeEnvironmentId: 'wsl-env' },
      []
    )?.workspaceId
    expect(workspaceId).toBe(pluginRuntimeWorkspaceId('wsl-env', rawId))
    expect(workspaceId).not.toBe(rawId)
  })
})
