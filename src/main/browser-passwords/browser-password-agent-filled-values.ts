/**
 * The saved passwords `orca browser login` filled, per browser tab (webContents id), so every reply
 * an agent gets can have them replaced with `[redacted]` (browser-password-agent-reply-scrub.ts).
 *
 * In memory only: never written to disk, logs, traces or crash reports. A tab's values stay through
 * document changes, since a page can carry the value into its next document, and go when the tab is
 * destroyed. No electron import, so the RPC dispatcher, which orcad bundles too, can read this; there
 * nothing is ever filled and the list stays empty.
 */
const valuesByTab = new Map<number, Set<string>>()
let allValues: readonly string[] = []

function rebuild(): void {
  const union = new Set<string>()
  for (const values of valuesByTab.values()) {
    for (const value of values) {
      union.add(value)
    }
  }
  // Longest first, so a value inside another leaves no part behind.
  allValues = [...union].sort((a, b) => b.length - a.length)
}

export function rememberBrowserPasswordAgentFilledValue(
  webContentsId: number,
  value: string
): void {
  if (value.length === 0) {
    return
  }
  let values = valuesByTab.get(webContentsId)
  if (!values) {
    values = new Set()
    valuesByTab.set(webContentsId, values)
  }
  if (!values.has(value)) {
    values.add(value)
    rebuild()
  }
}

/** The tab was destroyed: its values are no longer kept. */
export function forgetBrowserPasswordAgentFilledValues(webContentsId: number): void {
  if (valuesByTab.delete(webContentsId)) {
    rebuild()
  }
}

/**
 * Every live tab's filled values, longest first. Not just the replying tab's: a page can move a value
 * into another tab (a new window, another tab's URL).
 */
export function browserPasswordAgentFilledValues(): readonly string[] {
  return allValues
}

export function resetBrowserPasswordAgentFilledValuesForTests(): void {
  valuesByTab.clear()
  allValues = []
}
