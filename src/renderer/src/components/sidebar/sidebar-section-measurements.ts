import { SIDEBAR_BOTS_MIN_HEIGHT, computeSidebarBotsMaxHeight } from '#shared/sidebar-bots-height'

/** Three rows of the Projects list (`min-h-30`). */
export const PROJECTS_KEPT_HEIGHT = 120
const PROJECTS_LIST_SELECTOR = ':scope > [data-sidebar-projects-list]:not(.hidden)'

export function renderedHeight(element: HTMLElement): number {
  return element.getBoundingClientRect().height
}

export function sectionMinimum(section: HTMLElement): number {
  return Math.max(
    SIDEBAR_BOTS_MIN_HEIGHT,
    Number.parseFloat(getComputedStyle(section).minHeight) || 0
  )
}

export function visibleProjectsList(section: HTMLElement): HTMLElement | null {
  return section.parentElement?.querySelector<HTMLElement>(PROJECTS_LIST_SELECTOR) ?? null
}

/** The other resizable section: Threads for Bots, Bots for Threads. */
export function siblingSection(section: HTMLElement): HTMLElement | null {
  const other = section.hasAttribute('data-sidebar-threads-split') ? 'bots' : 'threads'
  return (
    section.parentElement?.querySelector<HTMLElement>(`:scope > [data-sidebar-${other}-split]`) ??
    null
  )
}

export function threadsSection(section: HTMLElement): HTMLElement | null {
  return section.hasAttribute('data-sidebar-threads-split') ? section : siblingSection(section)
}

export function botsSection(section: HTMLElement): HTMLElement | null {
  return section.hasAttribute('data-sidebar-bots-split') ? section : siblingSection(section)
}

/** A folded section has no seam. */
export function isSectionOpen(section: HTMLElement): boolean {
  return section.isConnected && section.querySelector(':scope > [role=separator]') !== null
}

/** Tallest a section may be dragged right now, from the live height its neighbors can give up. */
export function measureSidebarBotsMaxHeight(section: HTMLElement): number {
  const list = visibleProjectsList(section)
  const sibling = siblingSection(section)
  const siblingSpare = sibling ? renderedHeight(sibling) - sectionMinimum(sibling) : 0
  if (!list && section.hasAttribute('data-sidebar-threads-split')) {
    const siblings = Array.from(section.parentElement?.children ?? [])
    const bottom = Math.max(...siblings.map((child) => child.getBoundingClientRect().bottom))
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

/** Tallest Bots may be dragged beside Projects: past its own rows it stops where Projects keeps three. */
export function measureBotsMaxHeightBesideProjects(section: HTMLElement): number {
  const max = measureSidebarBotsMaxHeight(section)
  const list = visibleProjectsList(section)
  const viewport = section.parentElement
  if (!list || !viewport) {
    return max
  }
  const rows = section.querySelector('.bot-sidebar-scrollbar')
  const hiddenRows = rows ? rows.scrollHeight - rows.clientHeight : 0
  const overflow = viewport.scrollHeight - viewport.clientHeight
  const spare = renderedHeight(list) - overflow - PROJECTS_KEPT_HEIGHT
  const limit = Math.floor(renderedHeight(section) + Math.max(hiddenRows, spare))
  return Math.min(max, Math.max(section.offsetHeight, limit))
}
