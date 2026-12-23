import { useLayoutEffect, useState, type RefObject } from 'react'

const SIDEBAR = '[data-settings-sidebar]'
/** In a narrow window Orca moves its sidebar into a sheet, outside the settings window. */
const SHEET = '[data-settings-navigation-sheet]'

/** Orca's own current page is not the one on screen while an organisation page is. */
const COVERED_PAGE_CLASSES = [
  '[&_[aria-current=false]]:bg-transparent!',
  '[&_[aria-current=false]]:font-normal!',
  '[&_[aria-current=false]]:text-worktree-sidebar-foreground/80!',
  '[&_[aria-current=false]]:hover:bg-worktree-sidebar-accent/70!'
]

type SidebarOptions = {
  orgPageShown: boolean
  /** Organisation pages match the search, so Orca's "nothing found" would be wrong. */
  orgPageFound: boolean
}

function setHidden(element: Element | null | undefined, hidden: boolean): void {
  if (element instanceof HTMLElement && element.hidden !== hidden) {
    element.hidden = hidden
  }
}

function markCoveredPage(sidebar: Element, host: HTMLElement, orgPageShown: boolean): void {
  const [from, to] = orgPageShown ? ['page', 'false'] : ['false', 'page']
  for (const row of sidebar.querySelectorAll<HTMLElement>(`[aria-current="${from}"]`)) {
    if (host.contains(row)) {
      continue
    }
    if (orgPageShown || row.dataset.current === 'true') {
      row.setAttribute('aria-current', to)
    } else {
      row.removeAttribute('aria-current')
    }
  }
}

function arrange(
  sidebar: Element,
  host: HTMLElement,
  { orgPageShown, orgPageFound }: SidebarOptions
): void {
  sidebar.classList.add('pt-1', ...COVERED_PAGE_CLASSES)
  const sheet = sidebar.closest(SHEET)
  // The settings window is dark whatever the app's theme is.
  sheet?.classList.add('dark')
  // Orca's order: "Back to app", the search field, then the results or the pages and the footer.
  const [backRow, , body, footer] = [...sidebar.children].filter(
    (child) => child instanceof HTMLDivElement && child !== host
  )
  // The sheet's own close button sits in that row.
  setHidden(sheet ? backRow?.querySelector('button') : backRow, true)
  if (footer) {
    setHidden(footer.querySelector(':scope > button[aria-label]'), true)
    const groups = body.firstElementChild
    if (groups && groups.firstElementChild !== host) {
      groups.prepend(host)
    }
  } else if (body) {
    if (body.previousElementSibling !== host) {
      body.before(host)
    }
    setHidden(body, orgPageFound && !body.querySelector('[role="listbox"]'))
  }
  markCoveredPage(sidebar, host, orgPageShown)
}

function watchRows(observer: MutationObserver, root: Element): void {
  observer.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['aria-current']
  })
}

/**
 * Orca's settings sidebar takes no pages from outside. This keeps the returned element as its first
 * group, or above the search results, and hides "Back to app" and the onboarding checklist.
 */
export function useQuiboOrcaSettingsSidebar(
  slotRef: RefObject<HTMLElement | null>,
  { orgPageShown, orgPageFound }: SidebarOptions
): HTMLElement {
  const [host] = useState(() => document.createElement('div'))
  useLayoutEffect(() => {
    const slot = slotRef.current
    if (!slot) {
      return
    }
    const update = (): void => {
      const inSlot = slot.querySelector(SIDEBAR)
      const sidebar = inSlot ?? document.querySelector(`${SHEET} ${SIDEBAR}`)
      if (!sidebar) {
        return
      }
      if (!inSlot) {
        watchRows(observer, sidebar)
      }
      arrange(sidebar, host, { orgPageShown, orgPageFound })
    }
    const observer = new MutationObserver(update)
    watchRows(observer, slot)
    observer.observe(document.body, { childList: true })
    update()
    return () => observer.disconnect()
  }, [slotRef, host, orgPageShown, orgPageFound])
  return host
}

/** Whether a click in Orca's sidebar opens one of its pages. */
export function opensOrcaSettingsPage(target: EventTarget, searching: boolean): boolean {
  const button = target instanceof Element ? target.closest('button') : null
  const sidebar = button?.closest(SIDEBAR)
  if (!button || !sidebar) {
    return false
  }
  return searching
    ? button.role === 'option'
    : // Not the rows that fold projects, nor the link that skips to the page.
      !button.hasAttribute('aria-expanded') && button.parentElement !== sidebar
}

export const isOrcaSettingsSearch = (target: EventTarget): boolean =>
  target instanceof HTMLInputElement &&
  target.role === 'combobox' &&
  target.closest(SIDEBAR) !== null

/** Nothing to do when the sidebar is not in its sheet. */
export function closeOrcaSettingsSheet(): void {
  document.querySelector<HTMLElement>(`${SHEET} > [data-slot="sheet-close"]`)?.click()
}
