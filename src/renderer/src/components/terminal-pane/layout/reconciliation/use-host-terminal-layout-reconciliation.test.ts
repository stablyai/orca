// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TerminalLayoutSnapshot } from '../../../../../../shared/workspace-layout/terminal-tab-types'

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

vi.mock('@/store/index', () => ({ useAppStore: { getState: () => ({}) } }))
// A paired server draws this workspace; its frame is the layout below.
vi.mock('@/runtime/workspace-layout/frames/paired-server-workspace', () => ({
  frameDrawnServerEnvironmentId: () => 'server-1'
}))

const { PaneManager } = await import('@/lib/pane-manager/pane-manager')
const { useHostTerminalLayoutReconciliation } =
  await import('./use-host-terminal-layout-reconciliation')
const { expectOwnSplitPane } =
  await import('@/runtime/workspace-layout/intents/layout-owner-pane-intents')

const LEAF_A = '11111111-1111-4111-8111-111111111111'
const LEAF_B = '22222222-2222-4222-8222-222222222222'
const LEAF_C = '33333333-3333-4333-8333-333333333333'
const LEAF_D = '44444444-4444-4444-8444-444444444444'
const TAB = 'tab-1'

const userPane: TerminalLayoutSnapshot = {
  root: { type: 'leaf', leafId: LEAF_A },
  activeLeafId: LEAF_A,
  expandedLeafId: null,
  ptyIdsByLeafId: { [LEAF_A]: 'remote:server-1@@pty-a' }
}

/** The paired server's frame after a split of the user's pane; it still names the pre-split active leaf. */
const splitFrame: TerminalLayoutSnapshot = {
  root: {
    type: 'split',
    direction: 'vertical',
    first: { type: 'leaf', leafId: LEAF_A },
    second: { type: 'leaf', leafId: LEAF_B }
  },
  activeLeafId: LEAF_A,
  expandedLeafId: null,
  ptyIdsByLeafId: { [LEAF_A]: 'remote:server-1@@pty-a', [LEAF_B]: 'remote:server-1@@pty-b' }
}

/** The same frame also carries another client's split of the pane it just added to the user. */
const splitFrameWithForeignPane: TerminalLayoutSnapshot = {
  root: {
    type: 'split',
    direction: 'vertical',
    first: { type: 'leaf', leafId: LEAF_A },
    second: {
      type: 'split',
      direction: 'vertical',
      first: { type: 'leaf', leafId: LEAF_B },
      second: { type: 'leaf', leafId: LEAF_C }
    }
  },
  activeLeafId: LEAF_A,
  expandedLeafId: null,
  ptyIdsByLeafId: {
    [LEAF_A]: 'remote:server-1@@pty-a',
    [LEAF_B]: 'remote:server-1@@pty-b',
    [LEAF_C]: 'remote:server-1@@pty-c'
  }
}

/** The frame of the user's own split once they had already moved to another of their panes; it keeps that pane active. */
const ownSplitFrameAfterUserMoved: TerminalLayoutSnapshot = {
  root: {
    type: 'split',
    direction: 'vertical',
    first: {
      type: 'split',
      direction: 'vertical',
      first: { type: 'leaf', leafId: LEAF_A },
      second: { type: 'leaf', leafId: LEAF_B }
    },
    second: { type: 'leaf', leafId: LEAF_D }
  },
  activeLeafId: LEAF_D,
  expandedLeafId: null,
  ptyIdsByLeafId: {
    [LEAF_A]: 'remote:server-1@@pty-a',
    [LEAF_B]: 'remote:server-1@@pty-b',
    [LEAF_D]: 'remote:server-1@@pty-d'
  }
}

/** The frame of a second split of the user's pane, once the first new pane is active. */
const secondSplitFrame: TerminalLayoutSnapshot = {
  root: {
    type: 'split',
    direction: 'vertical',
    first: {
      type: 'split',
      direction: 'vertical',
      first: { type: 'leaf', leafId: LEAF_A },
      second: { type: 'leaf', leafId: LEAF_C }
    },
    second: { type: 'leaf', leafId: LEAF_B }
  },
  activeLeafId: LEAF_B,
  expandedLeafId: null,
  ptyIdsByLeafId: {
    [LEAF_A]: 'remote:server-1@@pty-a',
    [LEAF_B]: 'remote:server-1@@pty-b',
    [LEAF_C]: 'remote:server-1@@pty-c'
  }
}

describe('panes a paired server adds to the tab the user is typing in', () => {
  let manager: InstanceType<typeof PaneManager>
  let hostLayoutLeafIdsRef: { current: ReadonlySet<string> }
  let hostRetiredLeafIdsRef: { current: ReadonlySet<string> }

  const typingIn = (): string | undefined =>
    manager.getPanes().find((pane) => pane.container.contains(document.activeElement))?.leafId

  function mountTab(): (layout: TerminalLayoutSnapshot) => void {
    const { rerender } = renderHook(
      (layout: TerminalLayoutSnapshot) =>
        useHostTerminalLayoutReconciliation({
          executeClosePane: () => {},
          hostRetiredLeafIdsRef,
          isActive: true,
          managerRef: { current: manager },
          terminalManager: manager,
          paneCount: manager.getPanes().length,
          paneTransportsRef: { current: new Map() },
          persistLayoutSnapshot: () => {},
          ptyRecoveryStatesByPaneId: {},
          restoredLayout: layout,
          suppressLayoutPersistRef: { current: false },
          tabId: TAB,
          worktreeId: 'repo-1::/workspace',
          hostLayoutLeafIdsRef
        }),
      { initialProps: userPane }
    )
    return rerender
  }

  beforeEach(() => {
    manager = new PaneManager(document.body.appendChild(document.createElement('div')), {
      linkOpenHint: () => ''
    })
    manager.createInitialPane({ leafId: LEAF_A, focus: false }).terminal.focus()
    hostLayoutLeafIdsRef = { current: new Set() }
    hostRetiredLeafIdsRef = { current: new Set() }
  })

  afterEach(() => {
    cleanup()
    manager.destroy()
    document.body.replaceChildren()
  })

  it('leaves the user on their pane when the split is not theirs', () => {
    mountTab()(splitFrame)

    expect(manager.getPanes().map((pane) => pane.leafId)).toEqual([LEAF_A, LEAF_B])
    expect(manager.getActivePane()?.leafId).toBe(LEAF_A)
    expect(typingIn()).toBe(LEAF_A)
  })

  it("keeps the new pane's keyboard on the user's own split", () => {
    expectOwnSplitPane(TAB, LEAF_A)

    mountTab()(splitFrame)

    expect(manager.getActivePane()?.leafId).toBe(LEAF_B)
    expect(typingIn()).toBe(LEAF_B)
  })

  it("keeps the user's own new pane active when the frame adds a foreign pane after it", () => {
    expectOwnSplitPane(TAB, LEAF_A)

    mountTab()(splitFrameWithForeignPane)

    expect(manager.getPanes().map((pane) => pane.leafId)).toEqual([LEAF_A, LEAF_B, LEAF_C])
    expect(manager.getActivePane()?.leafId).toBe(LEAF_B)
    expect(typingIn()).toBe(LEAF_B)
  })

  it("keeps the pane the user moved to active when their own split's frame arrives after", () => {
    const paneD = manager.splitPane(manager.getPanes()[0].id, 'horizontal', { leafId: LEAF_D })
    if (paneD === null) {
      throw new Error('the second pane was not created')
    }
    expectOwnSplitPane(TAB, LEAF_A)
    manager.setActivePane(paneD.id)

    mountTab()(ownSplitFrameAfterUserMoved)

    expect(manager.getPanes().map((pane) => pane.leafId)).toEqual([LEAF_A, LEAF_D, LEAF_B])
    expect(manager.getActivePane()?.leafId).toBe(LEAF_D)
    expect(typingIn()).toBe(LEAF_D)
  })

  it('ends on the newest pane after two quick splits of the same pane', () => {
    expectOwnSplitPane(TAB, LEAF_A)
    expectOwnSplitPane(TAB, LEAF_A)
    const draw = mountTab()

    draw(splitFrame)
    draw(secondSplitFrame)

    expect(manager.getActivePane()?.leafId).toBe(LEAF_C)
    expect(typingIn()).toBe(LEAF_C)
  })

  it('ends on the newest pane when both replies land before the first frame', () => {
    const settleFirst = expectOwnSplitPane(TAB, LEAF_A)
    const settleSecond = expectOwnSplitPane(TAB, LEAF_A)
    settleFirst(LEAF_B)
    settleSecond(LEAF_C)
    const draw = mountTab()

    draw(splitFrame)
    draw(secondSplitFrame)

    expect(manager.getActivePane()?.leafId).toBe(LEAF_C)
    expect(typingIn()).toBe(LEAF_C)
  })
})
