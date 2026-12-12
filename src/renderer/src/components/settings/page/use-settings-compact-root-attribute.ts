import { useLayoutEffect } from 'react'

const SETTINGS_COMPACT_ATTRIBUTE = 'data-settings-compact'

/**
 * Marks the document while compact Settings is shown, so shell chrome outside the page (the parked
 * floating-workspace launcher) can step aside without a shell-wide :has() selector.
 */
export function useSettingsCompactRootAttribute(compact: boolean): void {
  useLayoutEffect(() => {
    if (!compact) {
      return
    }
    const root = document.documentElement
    root.setAttribute(SETTINGS_COMPACT_ATTRIBUTE, '')
    return () => root.removeAttribute(SETTINGS_COMPACT_ATTRIBUTE)
  }, [compact])
}
