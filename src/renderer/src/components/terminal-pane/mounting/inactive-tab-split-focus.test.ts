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

// Main takes a startup split's request; the frame the test then draws is main's answer.
const rpc = vi.hoisted(() =>
  vi.fn(async (_target: unknown, _method: string, _params: { newLeafId: string }) => ({}))
)
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc }))

const { PaneManager } = await import('@/lib/pane-manager/pane-manager')
const { replayTerminalLayout } = await import('../layout/terminal-layout-replay')
const { runTerminalPaneBootstrapSplits } = await import('./terminal-pane-mount-bootstrap')
const { reconcileMountedPanesToLayout } =
  await import('../layout/reconciliation/terminal-pane-frame-reconciliation')
const { splitPaneInMain } = await import('../layout/split/terminal-pane-split-in-main')

const LEAF_A = '11111111-1111-4111-8111-111111111111'
const LEAF_B = '22222222-2222-4222-8222-222222222222'
const TAB = 'tab-1'
const WORKTREE = 'repo-1::/workspace'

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

describe("panes main's frame adds to the tab the user is typing in", () => {
  let manager: InstanceType<typeof PaneManager>
  let focusedLeaves: string[]

  const recordFocus = (event: FocusEvent): void => {
    const pane = event.target instanceof Element ? event.target.closest('[data-leaf-id]') : null
    focusedLeaves.push(pane?.getAttribute('data-leaf-id') ?? 'outside')
  }

  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', () => 1)
    vi.stubGlobal('cancelAnimationFrame', () => {})
    rpc.mockClear()
    manager = new PaneManager(document.body.appendChild(document.createElement('div')), {
      linkOpenHint: () => ''
    })
    manager.createInitialPane({ leafId: LEAF_A, focus: false }).terminal.focus()
    focusedLeaves = []
    document.addEventListener('focusin', recordFocus)
  })

  afterEach(() => {
    document.removeEventListener('focusin', recordFocus)
    manager.destroy()
    document.body.replaceChildren()
    vi.unstubAllGlobals()
  })

  /** Main's first frame after a split of the user's pane: the new pane, its terminal not bound yet. */
  function drawSplitFrame(newLeafId: string): void {
    reconcileMountedPanesToLayout({
      tabId: TAB,
      manager,
      layout: {
        root: {
          type: 'split',
          direction: 'vertical',
          first: { type: 'leaf', leafId: LEAF_A },
          second: { type: 'leaf', leafId: newLeafId }
        },
        activeLeafId: LEAF_A,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF_A]: 'pty-a' }
      },
      closePane: () => {},
      isExpanded: false,
      isAttached: () => true
    })
  }

  function focusAfterSplit(newLeafId: string): Record<string, string | boolean> {
    const name = (leafId: string | undefined): string =>
      leafId === LEAF_A ? 'user pane' : leafId === newLeafId ? 'new pane' : 'outside'
    const typingIn = manager
      .getPanes()
      .find((pane) => pane.container.contains(document.activeElement))
    return {
      active: name(manager.getActivePane()?.leafId),
      typing: name(typingIn?.leafId),
      newPaneEverFocused: focusedLeaves.includes(newLeafId)
    }
  }

  it("keeps the user's keyboard when an agent's `orca terminal split` or another window adds a pane", () => {
    // This window asked for no split, so the pane it draws mounts beside the user's.
    drawSplitFrame(LEAF_B)

    expect(focusAfterSplit(LEAF_B)).toEqual({
      active: 'user pane',
      typing: 'user pane',
      newPaneEverFocused: false
    })
  })

  it('leaves focus outside the panes, such as the chat composer, where it is', () => {
    const composer = document.body.appendChild(document.createElement('textarea'))
    composer.focus()

    drawSplitFrame(LEAF_B)

    expect(document.activeElement).toBe(composer)
    expect(focusAfterSplit(LEAF_B)).toEqual({
      active: 'user pane',
      typing: 'outside',
      newPaneEverFocused: false
    })
  })

  it.each<{ split: string; keepSourceFocused?: true; expected: Record<string, string | boolean> }>([
    {
      split: "a startup split keeps its source pane's keyboard",
      keepSourceFocused: true,
      expected: { active: 'user pane', typing: 'user pane', newPaneEverFocused: false }
    },
    {
      split: "the user's own split gives the new pane the keyboard",
      expected: { active: 'new pane', typing: 'new pane', newPaneEverFocused: true }
    }
  ])('$split', ({ keepSourceFocused, expected }) => {
    splitPaneInMain(
      {
        worktreeId: WORKTREE,
        tabId: TAB,
        sourceLeafId: LEAF_A,
        direction: 'vertical',
        cwd: '/workspace',
        keepSourceFocused
      },
      () => {}
    )
    const newLeafId = rpc.mock.lastCall?.[2].newLeafId ?? 'no split asked'
    drawSplitFrame(newLeafId)

    expect(focusAfterSplit(newLeafId)).toEqual(expected)
  })
})

describe('a split pane that goes away', () => {
  let manager: InstanceType<typeof PaneManager>
  let endingPaneId: number

  const keyboardIn = (): string | undefined =>
    manager.getPanes().find((pane) => pane.container.contains(document.activeElement))?.leafId

  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', () => 1)
    vi.stubGlobal('cancelAnimationFrame', () => {})
    manager = new PaneManager(document.body.appendChild(document.createElement('div')), {
      linkOpenHint: () => ''
    })
    const survivor = manager.createInitialPane({ leafId: LEAF_A, focus: false })
    endingPaneId = manager.splitPane(survivor.id, 'vertical', { leafId: LEAF_B })?.id ?? -1
  })

  afterEach(() => {
    manager.destroy()
    document.body.replaceChildren()
    vi.unstubAllGlobals()
  })

  function moveKeyboardTo(html: string): Element | null {
    document.body.insertAdjacentHTML('beforeend', html)
    document.querySelector<HTMLElement>('[data-user-is-here]')?.focus()
    return document.activeElement
  }

  it.each([
    ['a commit message', '<textarea data-user-is-here></textarea>'],
    ['a dialog field', '<div role="dialog"><input data-user-is-here /></div>'],
    ['the code editor', '<div class="native-edit-context" tabindex="0" data-user-is-here></div>'],
    ['another terminal', '<textarea class="xterm-helper-textarea" data-user-is-here></textarea>'],
    ['a file row', '<button data-user-is-here>README.md</button>']
  ])('ending by itself leaves the keyboard in %s', (_place, html) => {
    const typingIn = moveKeyboardTo(html)
    expect(typingIn?.hasAttribute('data-user-is-here')).toBe(true)

    manager.closePane(endingPaneId)

    expect(manager.getActivePane()?.leafId).toBe(LEAF_A)
    expect(document.activeElement).toBe(typingIn)
  })

  it('ending by itself hands the keyboard it held to the pane beside it', () => {
    expect(keyboardIn()).toBe(LEAF_B)

    manager.closePane(endingPaneId)

    expect(keyboardIn()).toBe(LEAF_A)
  })

  it('closed by the user from a button moves the keyboard to the pane beside it', () => {
    moveKeyboardTo('<button data-user-is-here>Close Pane</button>')

    manager.closePane(endingPaneId, true)

    expect(keyboardIn()).toBe(LEAF_A)
  })
})
