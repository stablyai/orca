import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  TabGroup,
  TabGroupLayoutNode
} from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TabDragItemData } from './tab-drag-data'
import { resolveActivePaneColumnSplitTarget } from './tab-group-panel-split-target'
import { TAB_GROUP_TAB_STRIP_HEIGHT_PX } from './tab-drop-zone'

function rect(left: number, top: number, width: number, height: number): DOMRect {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolver only reads these edge fields.
  return { left, top, width, height, right: left + width, bottom: top + height } as DOMRect
}

const groupsByWorktree: Record<string, TabGroup[]> = {
  'wt-1': [
    { id: 'group-1', worktreeId: 'wt-1', activeTabId: 'tab-1', tabOrder: ['tab-1', 'tab-3'] },
    {
      id: 'group-2',
      worktreeId: 'wt-1',
      activeTabId: 'tab-2',
      tabOrder: ['tab-2', 'tab-4'],
      floating: true
    }
  ]
}
const layoutByWorktree: Record<string, TabGroupLayoutNode> = {
  'wt-1': {
    type: 'split',
    direction: 'horizontal',
    ratio: 0.5,
    first: { type: 'leaf', groupId: 'group-1' },
    second: { type: 'leaf', groupId: 'group-2' }
  }
}
const floatingPanelRect = rect(500, 0, 400, 600)

// The main group either sits beside the floating panel or lies under it.
function geometry(mainWidth: number) {
  const main = {
    groupId: 'group-1',
    panelRect: rect(0, 0, mainWidth, 600),
    bodyRect: rect(0, TAB_GROUP_TAB_STRIP_HEIGHT_PX, mainWidth, 600 - TAB_GROUP_TAB_STRIP_HEIGHT_PX)
  }
  const floating = {
    groupId: 'group-2',
    panelRect: floatingPanelRect,
    bodyRect: rect(500, TAB_GROUP_TAB_STRIP_HEIGHT_PX, 400, 600 - TAB_GROUP_TAB_STRIP_HEIGHT_PX)
  }
  return {
    entries: [main, floating],
    byGroupId: new Map([
      ['group-1', main],
      ['group-2', floating]
    ])
  }
}

function stubFloatingPanel(open: boolean): void {
  vi.stubGlobal('document', {
    querySelector: vi.fn((selector: string) =>
      selector.includes('data-worktree-floating-panel')
        ? {
            getAttribute: (name: string) => (name === 'aria-hidden' ? String(!open) : null),
            getBoundingClientRect: () => floatingPanelRect
          }
        : null
    ),
    querySelectorAll: vi.fn(() => [])
  })
}

function resolveDrag(sourceGroupId: string, mainWidth: number) {
  const pointer = { x: 880, y: 300 }
  const activeData: TabDragItemData = {
    kind: 'tab',
    worktreeId: 'wt-1',
    groupId: sourceGroupId,
    unifiedTabId: 'tab-1',
    visibleTabId: 'tab-1',
    tabType: 'terminal',
    label: 'tab-1'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolver reads only active.data and over from the drag event.
  const event = {
    active: { data: { current: activeData } },
    over: null
  } as unknown as Parameters<typeof resolveActivePaneColumnSplitTarget>[0]['event']
  return resolveActivePaneColumnSplitTarget({
    event,
    groupsByWorktree,
    layoutByWorktree,
    worktreeId: 'wt-1',
    getDragPointer: () => pointer,
    geometry: geometry(mainWidth)
  })
}

describe('resolveActivePaneColumnSplitTarget with a workspace floating group', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("a drag from the main layout ignores the floating group's body", () => {
    stubFloatingPanel(false)
    expect(resolveDrag('group-1', 480)).toBeNull()
  })

  it('a drag from the main layout gets no split target under the open floating panel', () => {
    stubFloatingPanel(true)
    expect(resolveDrag('group-1', 900)).toBeNull()
  })

  it('a drag from the floating group gets no split target', () => {
    stubFloatingPanel(true)
    expect(resolveDrag('group-2', 480)).toBeNull()
  })
})
