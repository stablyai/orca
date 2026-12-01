import type { SettingsFocusCandidate, SettingsFocusChain } from './settings-nav-drawer-handle'

export const element = (
  el: HTMLElement | null | undefined,
  reveal?: boolean
): SettingsFocusCandidate | null => (el ? { element: el, reveal } : null)

/** Marks requests made inside the shell's own layout effect so they evaluate synchronously. */
export function runInLayoutEffect(flag: { current: boolean }, body: () => void): void {
  flag.current = true
  try {
    body()
  } finally {
    flag.current = false
  }
}

/** Where focus goes after a pick or a parent action: the visible heading, the section, then the toggle. */
export function buildPickChain(
  activeSectionId: () => string,
  toggle: () => HTMLElement | null
): SettingsFocusChain {
  const section = (): HTMLElement | null =>
    document.querySelector<HTMLElement>(
      `section[data-settings-section="${CSS.escape(activeSectionId())}"]`
    )
  const focusTarget = (el: HTMLElement | null | undefined): SettingsFocusCandidate | null => {
    if (!el) {
      return null
    }
    // Announcement targets, not controls: focusable only programmatically, no ring.
    el.tabIndex = -1
    el.dataset.settingsFocusTarget = ''
    return { element: el }
  }
  return [
    () => focusTarget(section()?.querySelector<HTMLElement>('h2')),
    () => {
      const el = section()
      if (el && !el.hasAttribute('aria-label')) {
        const title = el.querySelector('h2')?.textContent?.trim()
        if (title) {
          el.setAttribute('aria-label', title)
        }
      }
      return focusTarget(el)
    },
    () => element(toggle())
  ]
}
