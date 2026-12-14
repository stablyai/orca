/** Only strips with detached windows need to subtract their fixed-width chips. */
export function reservePaneActionsBesideChips(
  chips: HTMLDivElement | null
): (() => void) | undefined {
  const row = chips?.parentElement
  if (!chips || !row) {
    return
  }
  const measure = (): void => {
    const remaining = row.getBoundingClientRect().width - chips.getBoundingClientRect().width
    // Pane Actions needs its 24px trigger and 8px of strip padding before tabs take their share.
    const minimum = Math.max(0, Math.min(116, remaining - 32))
    row.style.setProperty('--plugin-tab-min', `${minimum}px`)
  }
  measure()
  const observer = new ResizeObserver(measure)
  observer.observe(row)
  observer.observe(chips)
  return () => {
    observer.disconnect()
    row.style.removeProperty('--plugin-tab-min')
  }
}
