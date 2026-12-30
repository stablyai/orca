import { resolveGroupTabFromVisibleId } from '@/components/tab-group/workspace-model/tab-group-visible-id'
import type { Tab, TabGroup } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'

type StripDrop =
  | { kind: 'tab'; tab: Tab; element: HTMLElement; rect: DOMRect }
  | { kind: 'insert'; index: number; rect: DOMRect }

/** The middle of a label is a tab destination. Its edges and empty strip space create a tab. */
export function resolveTerminalTabStripDropTarget(
  strip: HTMLElement,
  group: TabGroup,
  tabs: readonly Tab[],
  hit: Element,
  x: number
): StripDrop | null {
  const bounds = strip.getBoundingClientRect()
  const at = (index: number, left: number): StripDrop | null => {
    const next = group.tabOrder[index]
    if (next && tabs.some((tab) => tab.id === next && tab.isPinned)) {
      return null
    }
    return {
      kind: 'insert',
      index,
      rect: new DOMRect(
        Math.min(bounds.right - 2, Math.max(bounds.left, left)),
        bounds.top,
        2,
        bounds.height
      )
    }
  }
  const create = hit.closest('[data-contextual-tour-target="tab-create-menu"]')
  if (create) {
    // Overflowing tabs can extend behind the new-tab button.
    return at(group.tabOrder.length, create.getBoundingClientRect().left)
  }
  const label = hit.closest<HTMLElement>('[data-tab-id]')
  if (!label && hit.closest('button')) {
    return null
  }
  let end = bounds.left
  const candidates = label ? [label] : strip.querySelectorAll<HTMLElement>('[data-tab-id]')
  for (const element of candidates) {
    const rect = element.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) {
      continue
    }
    end = rect.right
    if (x > rect.right) {
      continue
    }
    const tab = resolveGroupTabFromVisibleId(tabs, element.dataset.tabId ?? '')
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
    return x < rect.left + rect.width / 2 ? at(index, rect.left) : at(index + 1, rect.right)
  }
  return at(group.tabOrder.length, end)
}
