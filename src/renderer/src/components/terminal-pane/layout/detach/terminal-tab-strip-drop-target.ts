import { compareTabRows, hasWrappedTabRows } from '@/components/tab-bar/strip/tab-strip-rows'
import { resolveGroupTabFromVisibleId } from '@/components/tab-group/workspace-model/tab-group-visible-id'
import type { Tab, TabGroup } from '#shared/workspace-layout/tab-groups/tab-types'

type StripDrop =
  | { kind: 'tab'; tab: Tab; element: HTMLElement; rect: DOMRect }
  | { kind: 'insert'; index: number; rect: DOMRect }

/** The middle of a label is a tab destination. Its edges and empty strip space create a tab. */
export function resolveTerminalTabStripDropTarget(
  strip: HTMLElement,
  group: TabGroup,
  tabs: readonly Tab[],
  hit: Element,
  x: number,
  y: number
): StripDrop | null {
  const bounds = strip.getBoundingClientRect()
  const wrapped = hasWrappedTabRows(strip)
  const at = (index: number, left: number, row: DOMRect): StripDrop | null => {
    const { top, height } = wrapped ? row : bounds
    const next = group.tabOrder[index]
    if (next && tabs.some((tab) => tab.id === next && tab.isPinned)) {
      return null
    }
    return {
      kind: 'insert',
      index,
      rect: new DOMRect(Math.min(bounds.right - 2, Math.max(bounds.left, left)), top, 2, height)
    }
  }
  const create = hit.closest('[data-contextual-tour-target="tab-create-menu"]')
  if (create) {
    // Overflowing tabs can extend behind the new-tab button.
    const rect = create.getBoundingClientRect()
    return at(group.tabOrder.length, rect.left, rect)
  }
  const label = hit.closest<HTMLElement>('[data-tab-id]')
  if (!label && hit.closest('button')) {
    return null
  }
  let end = { index: group.tabOrder.length, left: bounds.left, row: bounds }
  const labels = [...strip.querySelectorAll<HTMLElement>('[data-tab-id]')]
  const rowOf = wrapped ? compareTabRows(labels, y) : null
  const candidates = label ? [label] : labels
  for (const element of candidates) {
    const rect = element.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0 || (!label && rowOf && rowOf(rect) !== 0)) {
      continue
    }
    const tab = resolveGroupTabFromVisibleId(tabs, element.dataset.tabId ?? '')
    const next = wrapped && tab ? group.tabOrder.indexOf(tab.id) + 1 : 0
    end = { index: next || group.tabOrder.length, left: rect.right, row: rect }
    if (x > rect.right) {
      continue
    }
    if (!tab || tab.groupId !== group.id) {
      return null
    }
    const edge = Math.min(14, rect.width * 0.2)
    if (label && x >= rect.left + edge && x <= rect.right - edge) {
      return { kind: 'tab', tab, element, rect }
    }
    const index = group.tabOrder.indexOf(tab.id)
    if (index === -1) {
      return null
    }
    return x < rect.left + rect.width / 2
      ? at(index, rect.left, rect)
      : at(index + 1, rect.right, rect)
  }
  return at(end.index, end.left, end.row)
}
