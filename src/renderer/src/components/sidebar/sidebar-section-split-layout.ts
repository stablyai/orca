import {
  SIDEBAR_BOTS_MIN_HEIGHT,
  computeSidebarBotsMaxHeight
} from '../../../../shared/sidebar-bots-height'
import { useAppStore } from '@/store'

export type ResizableSidebarSection = 'bots' | 'bot-groups' | 'threads'

// The hook's numeric size; 0 renders the class's default cap.
export const DEFAULT_CAP = 0
const PROJECTS_LIST_SELECTOR = ':scope > [data-sidebar-projects-list]:not(.hidden)'
const RESIZABLE_SECTION_SELECTOR =
  ':scope > [data-sidebar-bots-split], :scope > [data-sidebar-bot-groups-split], :scope > [data-sidebar-threads-split]'
const SIZED_ATTRIBUTE = 'data-sidebar-section-sized'
const SPLIT_SELECTOR = '[data-sidebar-bots-split], [data-sidebar-bot-groups-split]'
export const SEARCH_HOLD_ATTRIBUTE = 'data-bots-search-hold'

export function sectionKindOf(section: HTMLElement): ResizableSidebarSection {
  if (section.hasAttribute('data-sidebar-threads-split')) {
    return 'threads'
  }
  if (section.hasAttribute('data-sidebar-bot-groups-split')) {
    return 'bot-groups'
  }
  return 'bots'
}

export function heightKeyOf(section: ResizableSidebarSection): 'bots' | 'botGroups' | 'threads' {
  return section === 'bot-groups' ? 'botGroups' : section
}

function renderedHeight(element: HTMLElement): number {
  return element.getBoundingClientRect().height
}

export function sectionMinimum(section: HTMLElement): number {
  return Math.max(
    SIDEBAR_BOTS_MIN_HEIGHT,
    Number.parseFloat(getComputedStyle(section).minHeight) || 0
  )
}

function visibleProjectsList(section: HTMLElement): HTMLElement | null {
  return section.parentElement?.querySelector<HTMLElement>(PROJECTS_LIST_SELECTOR) ?? null
}

/** Every other resizable section in the same sidebar viewport. */
function siblingSections(section: HTMLElement): HTMLElement[] {
  const candidates = section.parentElement?.querySelectorAll<HTMLElement>(
    RESIZABLE_SECTION_SELECTOR
  )
  if (!candidates) {
    return []
  }
  return Array.from(candidates).filter((candidate) => candidate !== section)
}

/** A folded section has no seam. */
export function isOpen(section: HTMLElement): boolean {
  return section.isConnected && section.querySelector(':scope > [role=separator]') !== null
}

/** Tallest a section may be dragged right now, from the live height its neighbors can give up. */
export function measureSidebarBotsMaxHeight(section: HTMLElement): number {
  const list = visibleProjectsList(section)
  const siblings = siblingSections(section)
  const siblingSpare = siblings.reduce(
    (sum, sibling) => sum + Math.max(0, renderedHeight(sibling) - sectionMinimum(sibling)),
    0
  )
  if (!list && section.hasAttribute('data-sidebar-threads-split')) {
    const children = Array.from(section.parentElement?.children ?? [])
    const bottom = Math.max(...children.map((child) => child.getBoundingClientRect().bottom))
    // Spare height sits in the auto margin above Threads, or below the last section.
    const free =
      (Number.parseFloat(getComputedStyle(section).marginTop) || 0) +
      Math.max(0, (section.parentElement?.getBoundingClientRect().bottom ?? bottom) - bottom)
    return computeSidebarBotsMaxHeight(renderedHeight(section), free, siblingSpare)
  }
  const viewport = section.parentElement
  // In a short window part of the list is already scrolled out of view, so it is not free.
  const overflow = viewport ? viewport.scrollHeight - viewport.clientHeight : 0
  return computeSidebarBotsMaxHeight(
    renderedHeight(section),
    list ? renderedHeight(list) - overflow : Infinity,
    siblingSpare
  )
}

export function applyBotsCap(section: HTMLElement, size: number): void {
  const height = size > DEFAULT_CAP ? `${size}px` : ''
  section.style.maxHeight = height
  section.toggleAttribute(SIZED_ATTRIBUTE, height !== '')
  if (section.hasAttribute('data-sidebar-threads-split')) {
    section.style.flexBasis = height
  }
}

/** Another open section during a resize, and the height it is held to until the end. */
type HeldSibling = { section: HTMLElement; height: number }

/** A user resize in progress: what to put back if it ends with no visible change. */
export type ResizeStart = { height: number; hold: string; siblings: HeldSibling[] }

export function openSiblings(section: HTMLElement): HTMLElement[] {
  if (!visibleProjectsList(section)) {
    return []
  }
  return siblingSections(section).filter(isOpen)
}

export function startUserResize(section: HTMLElement): ResizeStart {
  const siblings = openSiblings(section).map((sibling) => ({
    section: sibling,
    height: renderedHeight(sibling)
  }))
  return {
    height: section.offsetHeight,
    hold: section.style.height,
    siblings
  }
}

/** Gives a section its own cap back; one that is folded or fills the sidebar has none. */
export function applySavedCap(section: HTMLElement | undefined): void {
  if (!section) {
    return
  }
  const { sidebarBotsHeight, sidebarBotGroupsHeight, sidebarThreadsHeight } = useAppStore.getState()
  const kind = sectionKindOf(section)
  const saved =
    kind === 'threads'
      ? sidebarThreadsHeight
      : kind === 'bot-groups'
        ? sidebarBotGroupsHeight
        : sidebarBotsHeight
  applyBotsCap(section, (isOpen(section) && saved) || DEFAULT_CAP)
}

/** What a section would take if nothing squeezed it. */
function unsqueezedHeight(section: HTMLElement): number {
  section.style.flexShrink = '0'
  const height = renderedHeight(section)
  section.style.flexShrink = ''
  return height
}

/** A resize the user is making while search holds the height moves the hold with it. */
export function applyUserResize(
  section: HTMLElement,
  size: number,
  { siblings }: ResizeStart
): void {
  applyBotsCap(section, size)
  // Until the resize ends only the neighbors give way: Projects first, then the other sections.
  section.style.flexShrink = visibleProjectsList(section) ? '0' : ''
  const liveOpen = new Set(openSiblings(section))
  for (const sibling of siblings) {
    if (liveOpen.has(sibling.section)) {
      applyBotsCap(sibling.section, sibling.height)
    }
  }
  if (size > DEFAULT_CAP && section.hasAttribute(SEARCH_HOLD_ATTRIBUTE)) {
    section.style.height = `${size}px`
  }
}

/** The size to keep if the window got shorter mid-drag: what fits with the other sections usable. */
export function fitUserResize(section: HTMLElement, size: number, start: ResizeStart): number {
  const viewport = section.parentElement
  if (!viewport || !visibleProjectsList(section)) {
    return size
  }
  const startHeights = new Map(start.siblings.map((item) => [item.section, item.height]))
  let missing = 0
  for (const sibling of openSiblings(section)) {
    const shown = renderedHeight(sibling)
    const wanted = startHeights.get(sibling) ?? unsqueezedHeight(sibling)
    missing += Math.max(0, Math.min(wanted, sectionMinimum(sibling)) - shown)
  }
  const excess = missing + viewport.scrollHeight - viewport.clientHeight
  if (excess < 1) {
    return size
  }
  const fitted = Math.floor(renderedHeight(section) - excess)
  return Math.max(Math.min(start.height, sectionMinimum(section)), fitted)
}

/** Ends the holds. Returns heights to save for any sibling section that the resize squeezed. */
export function endUserResize(
  section: HTMLElement,
  moved: boolean
): Partial<Record<'bots' | 'botGroups' | 'threads', number>> {
  const siblings = openSiblings(section)
  if (siblings.length === 0) {
    section.style.flexShrink = ''
    return {}
  }
  const snapshots = siblings.map((sibling) => {
    const shown = renderedHeight(sibling)
    const squeezed = unsqueezedHeight(sibling) - shown >= 1
    return { sibling, shown, squeezed }
  })
  section.style.flexShrink = ''
  const updates: Partial<Record<'bots' | 'botGroups' | 'threads', number>> = {}
  for (const { sibling, shown, squeezed } of snapshots) {
    applySavedCap(sibling)
    const growth = renderedHeight(sibling) - shown
    if (!moved || growth <= -1 || (growth < 1 && !squeezed)) {
      continue
    }
    const height = Math.floor(shown)
    applyBotsCap(sibling, height)
    updates[heightKeyOf(sectionKindOf(sibling))] = height
  }
  return updates
}

/** Holds a Bots or Bot Groups section at the height search opened with, so neither results nor an
 *  empty state resizes it or moves Projects. Returns the release, which hands height back to content. */
export function holdSidebarBotsHeightForSearch(inside: Element): () => void {
  const section = inside.closest<HTMLElement>(SPLIT_SELECTOR)
  if (!section) {
    return () => {}
  }
  section.style.height = `${section.offsetHeight}px`
  section.setAttribute(SEARCH_HOLD_ATTRIBUTE, '')
  return () => {
    section.removeAttribute(SEARCH_HOLD_ATTRIBUTE)
    section.style.height = ''
  }
}
