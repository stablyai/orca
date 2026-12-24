import { describe, expect, it } from 'vitest'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { PaneForegroundAgentEntry } from '@/store/slices/agent-status/pane-authority/pane-foreground-agent'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import { agentWorkspaceIds } from './quibo-agent-workspaces'

const LEAF = '6f1d6f0a-6a52-4b0e-9d6c-3f0f6f1b2a11'

const terminal = (id: string, extra: Partial<TerminalTab> = {}): TerminalTab => ({
  id,
  ptyId: null,
  worktreeId: id,
  title: 'zsh',
  customTitle: null,
  color: null,
  sortOrder: 0,
  createdAt: 0,
  ...extra
})

function idsOf(
  tabs: readonly TerminalTab[],
  foreground: Record<string, PaneForegroundAgentEntry> = {},
  open: readonly string[] = tabs.map(({ id }) => id)
): readonly string[] {
  return [
    ...agentWorkspaceIds({
      tabsByWorktree: Object.fromEntries(tabs.map((tab) => [tab.id, [tab]])),
      ptyIdsByTabId: Object.fromEntries(open.map((id) => [id, [`pty-${id}`]])),
      terminalLayoutsByTabId: Object.fromEntries(
        tabs.map(({ id }) => [
          id,
          { root: { type: 'leaf', leafId: LEAF }, activeLeafId: LEAF, expandedLeafId: null }
        ])
      ),
      agentStatusByPaneKey: acceptedAgentStatuses(),
      sleepingAgentSessionsByPaneKey: {},
      paneForegroundAgentByPaneKey: Object.fromEntries(
        Object.entries(foreground).map(([id, entry]) => [makePaneKey(id, LEAF), entry])
      )
    })
  ]
}

describe('agentWorkspaceIds', () => {
  it('counts agents, not shells, closed terminals or agents that quit', () => {
    const launched = { launchAgent: 'claude' } as const
    expect(
      idsOf(
        [
          terminal('shell'),
          terminal('launched', launched),
          terminal('typed'),
          terminal('quit', launched),
          terminal('closed', launched)
        ],
        {
          typed: { agent: 'codex', agentEvidence: 'process-read', shellForeground: false },
          quit: { agent: null, shellForeground: true }
        },
        ['shell', 'launched', 'typed', 'quit']
      )
    ).toEqual(['launched', 'typed'])
  })
})
