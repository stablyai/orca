import { describe, expect, it } from 'vitest'
import { pluginWorkspaceContextSchema } from '../../../../shared/plugins/workers/plugin-host-api'
import {
  pluginFrameWorkspaceContext,
  pluginWorkspaceTerminal,
  projectPluginWorkspaceAgents,
  projectPluginWorkspaceContext
} from './plugin-workspace-projection'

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

describe('projectPluginWorkspaceContext', () => {
  it('preserves bot attribution through projection, frame filtering, and schema validation', () => {
    const botContext = projectPluginWorkspaceContext(
      {
        worktreeId: 'r1::/wt/bot-owned',
        branch: 'refs/heads/feat/bot',
        displayName: 'bot-wt',
        bot: { id: 'bot-1', name: 'Reviewer Bot' }
      },
      []
    )
    expect(botContext).toEqual({
      workspaceId: 'r1::/wt/bot-owned',
      branch: 'feat/bot',
      displayName: 'bot-wt',
      terminals: [],
      bot: { id: 'bot-1', name: 'Reviewer Bot' }
    })
    expect(pluginWorkspaceContextSchema.parse(botContext)).toEqual(botContext)

    const framedBot = pluginFrameWorkspaceContext(botContext)
    expect(framedBot).toEqual({
      branch: 'feat/bot',
      displayName: 'bot-wt',
      terminals: [],
      bot: { id: 'bot-1', name: 'Reviewer Bot' }
    })
    expect(pluginWorkspaceContextSchema.parse(framedBot)).toEqual(framedBot)

    const personContext = projectPluginWorkspaceContext(
      {
        worktreeId: 'folder:person-folder',
        branch: '',
        displayName: 'Scratch'
      },
      []
    )
    expect(personContext).toEqual({
      workspaceId: 'folder:person-folder',
      branch: '',
      displayName: 'Scratch',
      terminals: [],
      bot: null
    })
    expect(pluginWorkspaceContextSchema.parse(personContext)).toEqual(personContext)
    expect(pluginFrameWorkspaceContext(personContext)).toEqual(personContext)
  })
})
