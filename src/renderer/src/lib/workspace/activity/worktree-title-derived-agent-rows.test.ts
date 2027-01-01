import { describe, expect, it } from 'vitest'
import type {
  TerminalLayoutSnapshot,
  TerminalTab
} from '#shared/workspace-layout/terminal-tab-types'
import {
  buildTitleDerivedAgentRows,
  resolveAgentTypeFromTerminalTitle
} from './worktree-title-derived-agent-rows'

const LEAF_ID = '11111111-1111-4111-8111-111111111111'

function makeTab(id: string, title: string): TerminalTab {
  return {
    id,
    ptyId: `pty-${id}`,
    worktreeId: 'wt-1',
    title,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
}

function makeLayout(leafId: string): TerminalLayoutSnapshot {
  return {
    root: { type: 'leaf', leafId },
    activeLeafId: leafId,
    expandedLeafId: null
  }
}

describe('resolveAgentTypeFromTerminalTitle', () => {
  it('resolves non-spinner explicit-title agents without requiring getAgentLabel', () => {
    expect(resolveAgentTypeFromTerminalTitle('OpenClaw')).toBe('openclaw')
    expect(resolveAgentTypeFromTerminalTitle('OpenClaw ready')).toBe('openclaw')
    expect(resolveAgentTypeFromTerminalTitle('OpenClaw - action required')).toBe('openclaw')
    expect(resolveAgentTypeFromTerminalTitle('Prime Agent')).toBe('prime-agent')
    expect(resolveAgentTypeFromTerminalTitle('Command Code')).toBe('command-code')
    expect(resolveAgentTypeFromTerminalTitle('task - qwen-code')).toBe('qwen-code')
    expect(resolveAgentTypeFromTerminalTitle('Agent Teams')).toBe('claude-agent-teams')
  })

  it('keeps existing behavior for mapped spinner titles and unanchored titles', () => {
    expect(resolveAgentTypeFromTerminalTitle('\u280b Codex')).toBe('codex')
    expect(resolveAgentTypeFromTerminalTitle('\u280b Working on tests')).toBeNull()
    expect(resolveAgentTypeFromTerminalTitle('zsh')).toBeNull()
  })
})

describe('buildTitleDerivedAgentRows', () => {
  it('builds a waiting row for non-spinner explicit-title permission frames', () => {
    const rows = buildTitleDerivedAgentRows({
      tabs: [makeTab('tab-openclaw', 'OpenClaw - action required')],
      ptyIdsByTabId: { 'tab-openclaw': ['pty-tab-openclaw'] },
      terminalLayoutsByTabId: { 'tab-openclaw': makeLayout(LEAF_ID) },
      seenPaneKeys: new Set(),
      now: 1000
    })

    expect(rows).toHaveLength(1)
    expect(rows[0]?.agentType).toBe('openclaw')
    expect(rows[0]?.state).toBe('waiting')
    expect(rows[0]?.entry.prompt).toBe('OpenClaw')
  })

  it('does not create rows for plain shell titles', () => {
    const rows = buildTitleDerivedAgentRows({
      tabs: [makeTab('tab-shell', 'zsh')],
      ptyIdsByTabId: { 'tab-shell': ['pty-tab-shell'] },
      terminalLayoutsByTabId: { 'tab-shell': makeLayout(LEAF_ID) },
      seenPaneKeys: new Set(),
      now: 1000
    })

    expect(rows).toEqual([])
  })
})
