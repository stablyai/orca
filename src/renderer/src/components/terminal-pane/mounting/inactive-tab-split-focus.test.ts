// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TerminalLayoutSnapshot } from '../../../../../shared/workspace-layout/terminal-tab-types'

// happy-dom has no canvas, so xterm cannot open; give each pane the focusable input xterm would.
vi.mock('@/lib/pane-manager/pane-lifecycle', async (importOriginal) => {
  const actual: object = await importOriginal()
  return {
    ...actual,
    openTerminal: (pane: { container: HTMLElement; terminal: { focus: () => void } }) => {
      const input = pane.container.appendChild(document.createElement('textarea'))
      pane.terminal.focus = () => input.focus()
    }
  }
})

const { PaneManager } = await import('@/lib/pane-manager/pane-manager')
const { replayTerminalLayout } = await import('../layout/terminal-layout-replay')
const { runTerminalPaneBootstrapSplits } = await import('./terminal-pane-mount-bootstrap')

const LEAF_A = '11111111-1111-4111-8111-111111111111'
const LEAF_B = '22222222-2222-4222-8222-222222222222'

describe('splits created while mounting an inactive tab', () => {
  let otherTabInput: HTMLTextAreaElement
  let manager: InstanceType<typeof PaneManager>

  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', () => 1)
    vi.stubGlobal('cancelAnimationFrame', () => {})
    otherTabInput = document.body.appendChild(document.createElement('textarea'))
    otherTabInput.focus()
    manager = new PaneManager(document.body.appendChild(document.createElement('div')), {
      linkOpenHint: () => ''
    })
  })

  afterEach(() => {
    manager.destroy()
    document.body.replaceChildren()
    vi.unstubAllGlobals()
  })

  it('restoring a split layout leaves keyboard focus in the tab the user is in', () => {
    const snapshot: TerminalLayoutSnapshot = {
      root: {
        type: 'split',
        direction: 'vertical',
        first: { type: 'leaf', leafId: LEAF_A },
        second: { type: 'leaf', leafId: LEAF_B }
      },
      activeLeafId: LEAF_B,
      expandedLeafId: null
    }

    replayTerminalLayout(manager, snapshot, false)

    expect(manager.getPanes().map((pane) => pane.leafId)).toEqual([LEAF_A, LEAF_B])
    expect(document.activeElement).toBe(otherTabInput)
  })

  it('the issue-command startup split leaves keyboard focus in the tab the user is in', () => {
    const source = manager.createInitialPane({ leafId: LEAF_A, focus: false })

    runTerminalPaneBootstrapSplits({
      manager,
      ptyDeps: {},
      issueCommandSplit: { command: 'echo issue' },
      isActive: false
    })

    expect(manager.getPanes()).toHaveLength(2)
    expect(manager.getActivePane()?.id).toBe(source.id)
    expect(document.activeElement).toBe(otherTabInput)
  })
})
