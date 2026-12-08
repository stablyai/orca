// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import type { TabGroupLayoutNode } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { makeTabGroup, makeUnifiedTab } from '../../store/slices/tabs/tab-group.test-fixture'
import { ConfirmationDialogContext } from '../dismiss/confirmation/confirmation-dialog-context'
import TabGroupPanel from './TabGroupPanel'

const WT = 'wt-tab-press-focus'
const declineConfirmation = async () => false

// B | (A over C), with the user working in C.
const layout: TabGroupLayoutNode = {
  type: 'split',
  direction: 'horizontal',
  first: { type: 'leaf', groupId: 'B' },
  second: {
    type: 'split',
    direction: 'vertical',
    first: { type: 'leaf', groupId: 'A' },
    second: { type: 'leaf', groupId: 'C' }
  }
}

function seed(tabsByGroup: Record<string, string[]>, activeGroupId: string): void {
  const groupIds = Object.keys(tabsByGroup)
  useAppStore.setState({
    activeWorktreeId: WT,
    unifiedTabsByWorktree: {
      [WT]: groupIds.flatMap((groupId) =>
        tabsByGroup[groupId].map((id) => makeUnifiedTab({ id, worktreeId: WT, groupId }))
      )
    },
    groupsByWorktree: {
      [WT]: groupIds.map((id) =>
        makeTabGroup({
          id,
          worktreeId: WT,
          tabOrder: tabsByGroup[id],
          activeTabId: tabsByGroup[id][0]
        })
      )
    },
    layoutByWorktree: { [WT]: layout },
    activeGroupIdByWorktree: { [WT]: activeGroupId }
  })
}

function renderPane(groupId: string): void {
  render(
    <ConfirmationDialogContext.Provider value={declineConfirmation}>
      <TooltipProvider>
        <TabGroupPanel
          groupId={groupId}
          worktreeId={WT}
          isVisible
          isFocused={useAppStore.getState().activeGroupIdByWorktree[WT] === groupId}
          hasSplitGroups
          reserveClosedExplorerToggleSpace={false}
          reserveCollapsedSidebarHeaderSpace={false}
        />
      </TooltipProvider>
    </ConfirmationDialogContext.Provider>
  )
}

function query(selector: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(selector)
  if (!element) {
    throw new Error(`No element matches ${selector}`)
  }
  return element
}

// The events Chromium sends for a real press: pointerdown, mousedown, pointerup, mouseup, then click (left) or auxclick (middle).
function pressWithButton(element: HTMLElement, button: 0 | 1): void {
  const buttons = button === 0 ? 1 : 4
  fireEvent.pointerDown(element, { button, buttons })
  fireEvent.mouseDown(element, { button, buttons })
  fireEvent.pointerUp(element, { button, buttons: 0 })
  fireEvent.mouseUp(element, { button, buttons: 0 })
  if (button === 0) {
    fireEvent.click(element)
  } else {
    fireEvent(element, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button }))
  }
}

afterEach(cleanup)

describe('pressing a tab in a split pane', () => {
  it.each([
    {
      name: 'closing the only tab of a pane with its X keeps the focused pane',
      tabs: { A: ['tab-A'], B: ['tab-B'], C: ['tab-C'] },
      pane: 'B',
      press: (): void => pressWithButton(query('[data-tab-id="tab-B"] [data-tab-close-button]'), 0),
      activeGroup: 'C',
      groups: ['A', 'C']
    },
    {
      name: 'middle-clicking the only tab of a pane keeps the focused pane',
      tabs: { A: ['tab-A'], B: ['tab-B'], C: ['tab-C'] },
      pane: 'B',
      press: (): void => pressWithButton(query('[data-tab-id="tab-B"]'), 1),
      activeGroup: 'C',
      groups: ['A', 'C']
    },
    {
      name: 'middle-clicking one of two tabs in another pane closes it without focusing that pane',
      tabs: { A: ['tab-A'], B: ['tab-B1', 'tab-B2'], C: ['tab-C'] },
      pane: 'B',
      press: (): void => pressWithButton(query('[data-tab-id="tab-B2"]'), 1),
      activeGroup: 'C',
      groups: ['A', 'B', 'C'],
      closedTab: 'tab-B2'
    },
    {
      name: 'middle-clicking a tab in the focused pane closes it and stays focused',
      tabs: { A: ['tab-A'], B: ['tab-B'], C: ['tab-C1', 'tab-C2'] },
      pane: 'C',
      press: (): void => pressWithButton(query('[data-tab-id="tab-C2"]'), 1),
      activeGroup: 'C',
      groups: ['A', 'B', 'C'],
      closedTab: 'tab-C2'
    },
    {
      name: 'left-clicking a tab in another pane focuses that pane',
      tabs: { A: ['tab-A'], B: ['tab-B1', 'tab-B2'], C: ['tab-C'] },
      pane: 'B',
      press: (): void => pressWithButton(query('[data-tab-id="tab-B2"]'), 0),
      activeGroup: 'B',
      groups: ['A', 'B', 'C']
    },
    {
      name: 'middle-pressing the empty strip of another pane focuses that pane',
      tabs: { A: ['tab-A'], B: ['tab-B'], C: ['tab-C'] },
      pane: 'B',
      press: (): void => pressWithButton(query('[data-tab-group-strip-id="B"]'), 1),
      activeGroup: 'B',
      groups: ['A', 'B', 'C']
    }
  ])('$name', ({ tabs, pane, press, activeGroup, groups, closedTab }) => {
    seed(tabs, 'C')
    renderPane(pane)

    press()

    const state = useAppStore.getState()
    expect(state.activeGroupIdByWorktree[WT]).toBe(activeGroup)
    expect(state.groupsByWorktree[WT]?.map((group) => group.id)).toEqual(groups)
    if (closedTab) {
      expect(state.unifiedTabsByWorktree[WT]?.map((tab) => tab.id)).not.toContain(closedTab)
    }
  })
})
