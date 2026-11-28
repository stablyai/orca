import { useAppStore } from '@/store/index'
import type { SettingsFocusChain, SettingsFocusReadiness } from './settings-nav-drawer-handle'
import type { SettingsShellWidthCapture } from './use-settings-shell-widths'
import { element } from './settings-shell-focus-chains'

type CrossingContext = {
  compact: boolean
  parentNarrow: boolean
  root: HTMLElement | null
  toggle: HTMLElement | null
  searchInput: HTMLInputElement | null
  isCurrent: (token: number) => boolean
  requestFocus: (
    chain: SettingsFocusChain,
    options: { token: number; ready?: SettingsFocusReadiness }
  ) => void
  pickChain: () => SettingsFocusChain
  setNavOpen: (open: boolean) => void
  setSearchQuery: (query: string) => void
}

/**
 * After a width commit, repairs only a lost focus owner recorded before it (a parent action's
 * counterpart, the toggle or current page row, the reopened search) or, for focus held by a popup the
 * crossing retired, settles once that popup releases. Newer or valid focus is never taken.
 */
export function repairSettingsShellCrossing(
  capture: SettingsShellWidthCapture,
  ctx: CrossingContext
): void {
  const {
    compact,
    parentNarrow,
    root,
    toggle,
    searchInput,
    isCurrent,
    requestFocus,
    pickChain,
    setNavOpen,
    setSearchQuery
  } = ctx
  const { focused, token, kind } = capture
  const active = document.activeElement
  // Repair only a lost owner: still on the hidden/unmounted control, or dropped to body/root.
  const lost =
    active === null ||
    active === document.body ||
    active === document.documentElement ||
    (active === focused &&
      !(focused.isConnected && focused.getClientRects().length > 0 && !focused.closest('[inert]')))
  const currentPageRow = (): HTMLElement | null =>
    root?.querySelector<HTMLElement>(':scope > aside [aria-current="page"]') ?? null
  // The ordinary owner for the new layout: the toggle in compact, the current page row in wide.
  const crossingChain: SettingsFocusChain = compact
    ? [() => element(toggle)]
    : [() => element(currentPageRow()), () => element(searchInput)]
  if (kind === 'overlay' && isCurrent(token)) {
    // A crossing retires the popup's action; once it releases, a valid restore stays, a lost one lands here.
    requestFocus(crossingChain, { token })
    return
  }
  if (!isCurrent(token) || !focused || !lost) {
    return
  }
  if (kind === 'parent') {
    const row = root?.querySelector<HTMLElement>('[data-settings-parent-action="row"]') ?? null
    const crumb = root?.querySelector<HTMLElement>('[data-settings-parent-action="crumb"]') ?? null
    const counterpart = compact && parentNarrow ? element(row, true) : element(crumb)
    requestFocus([() => counterpart, ...pickChain()], { token })
    return
  }
  if (compact && kind === 'aside') {
    const query = useAppStore.getState().settingsSearchInputQuery
    if (focused === searchInput && query.trim() !== '') {
      // The closed drawer was inert for one commit; reopen it and put focus back in the search.
      setNavOpen(true)
      requestFocus([() => element(searchInput)], { token, ready: 'drawerOpen' })
      return
    }
    if (query !== '') {
      setSearchQuery('')
    }
    requestFocus([() => element(toggle)], { token })
    return
  }
  // Widening unmounts both the drawer toggle and the drawer's own close button; either loses focus here.
  if (!compact && (kind === 'toggle' || kind === 'aside')) {
    requestFocus(crossingChain, { token })
  }
}
