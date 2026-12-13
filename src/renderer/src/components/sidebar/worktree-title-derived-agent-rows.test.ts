import { describe, expect, it } from 'vitest'
import type {
  TerminalLayoutSnapshot,
  TerminalTab
} from '../../../../shared/workspace-layout/terminal-tab-types'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import {
  buildTitleDerivedAgentRows
} from './workspace-card/activity/worktree-title-derived-agent-rows'

const TITLE = '⠋ Claude Code'
const LEAF_A = '11111111-1111-4111-8111-111111111111'
const LEAF_B = '22222222-2222-4222-8222-222222222222'

function buildRows(ptyIds: string[], layout: TerminalLayoutSnapshot) {
  const tab = {
    id: 'tab-1',
    ptyId: ptyIds[0] ?? null,
    worktreeId: 'worktree-1',
    title: TITLE,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  } satisfies TerminalTab

  return buildTitleDerivedAgentRows({
    tabs: [tab],
    runtimePaneTitlesByTabId: { 'tab-1': { 1: TITLE } },
    ptyIdsByTabId: { 'tab-1': ptyIds },
    terminalLayoutsByTabId: { 'tab-1': layout },
    seenPaneKeys: new Set(),
    now: 100
  })
}

describe('buildTitleDerivedAgentRows', () => {
  it('uses a rootless title PTY binding instead of a different active leaf', () => {
    const layout = {
      root: null,
      activeLeafId: LEAF_B,
      expandedLeafId: null,
      ptyIdsByLeafId: { [LEAF_A]: 'pty-a', [LEAF_B]: 'pty-b' }
    } satisfies TerminalLayoutSnapshot

    const rows = buildRows(['pty-a'], layout)

    expect(rows.map((row) => row.paneKey)).toEqual([makePaneKey('tab-1', LEAF_A)])
  })

  it('skips a rootless title when its PTY cannot be matched to one leaf', () => {
    const layout = {
      root: null,
      activeLeafId: LEAF_B,
      expandedLeafId: null,
      ptyIdsByLeafId: { [LEAF_A]: 'pty-a', [LEAF_B]: 'pty-b' }
    } satisfies TerminalLayoutSnapshot

    expect(buildRows(['pty-a', 'pty-b'], layout)).toEqual([])
  })

  it('keeps the active leaf fallback for one rootless PTY without competing bindings', () => {
    const layout = {
      root: null,
      activeLeafId: LEAF_A,
      expandedLeafId: null
    } satisfies TerminalLayoutSnapshot

    const rows = buildRows(['pty-a'], layout)

    expect(rows.map((row) => row.paneKey)).toEqual([makePaneKey('tab-1', LEAF_A)])
  })
})
