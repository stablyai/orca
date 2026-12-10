/** Whether keyboard focus is inside the floating Settings window, i.e. the current action started there. */
export function isFocusInSettingsWindow(): boolean {
  return (
    typeof document !== 'undefined' &&
    document.activeElement?.closest('[data-settings-window]') != null
  )
}
