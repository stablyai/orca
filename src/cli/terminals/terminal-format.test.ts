import { describe, expect, it } from 'vitest'
import { formatTerminalList, formatTerminalShow } from './terminal-format'
import type {
  RuntimeTerminalListResult,
  RuntimeTerminalShow,
  RuntimeTerminalSummary
} from '../../shared/terminal/runtime/runtime-terminal-contracts'

const baseTerminal: RuntimeTerminalSummary = {
  handle: 'term-1',
  ptyId: 'pty-1',
  worktreeId: 'wt-1',
  worktreePath: '/repo',
  branch: 'main',
  tabId: 'tab-1',
  leafId: 'leaf-1',
  title: 'Shell',
  connected: true,
  writable: true,
  lastOutputAt: null,
  preview: ''
}

describe('terminal size in CLI output', () => {
  it('shows the reported grid size on show', () => {
    const result: { terminal: RuntimeTerminalShow } = {
      terminal: {
        ...baseTerminal,
        paneRuntimeId: -1,
        rendererGraphEpoch: 1,
        size: { cols: 120, rows: 40 }
      }
    }

    expect(formatTerminalShow(result)).toContain('size: 120x40')
  })

  it('says unknown on show when the host reported no size', () => {
    const result: { terminal: RuntimeTerminalShow } = {
      terminal: { ...baseTerminal, paneRuntimeId: -1, rendererGraphEpoch: 1 }
    }

    expect(formatTerminalShow(result)).toContain('size: unknown')
  })

  it('shows the grid size per row on list, and omits it when unknown', () => {
    const result: RuntimeTerminalListResult = {
      terminals: [
        { ...baseTerminal, size: { cols: 80, rows: 24 } },
        { ...baseTerminal, handle: 'term-2', ptyId: 'pty-2' }
      ],
      totalCount: 2,
      truncated: false
    }

    const lines = formatTerminalList(result).split('\n')
    expect(lines[0]).toContain('size=80x24')
    expect(lines.join('\n')).not.toContain('size=undefined')
    expect(formatTerminalList({ ...result, terminals: [result.terminals[1]!] })).not.toContain(
      'size='
    )
  })
})
