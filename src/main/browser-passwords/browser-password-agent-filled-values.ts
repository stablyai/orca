/**
 * The saved passwords `orca browser login` filled, so every reply an agent gets can have them
 * replaced with `[redacted]` (browser-password-agent-reply-scrub.ts).
 *
 * In memory only: never written to disk, logs, traces or crash reports. Kept until the app quits,
 * not just while the tab that got the fill is open: a page can carry the value into another tab (a
 * new window, another tab's URL), and a reply can still be on its way when the tab closes. No
 * electron import, so the RPC dispatcher, which orcad bundles too, can read this; there nothing is
 * ever filled and the list stays empty.
 */
const values = new Set<string>()
let allValues: readonly string[] = []

export function rememberBrowserPasswordAgentFilledValue(value: string): void {
  if (value.length === 0 || values.has(value)) {
    return
  }
  values.add(value)
  // Longest first, so a value inside another leaves no part behind.
  allValues = [...values].sort((a, b) => b.length - a.length)
}

/** Every value Orca filled since the app started, longest first. */
export function browserPasswordAgentFilledValues(): readonly string[] {
  return allValues
}

export function resetBrowserPasswordAgentFilledValuesForTests(): void {
  values.clear()
  allValues = []
}
