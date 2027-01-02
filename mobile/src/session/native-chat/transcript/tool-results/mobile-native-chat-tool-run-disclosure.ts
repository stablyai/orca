/** Whether a run starts open: a failure opens it unless the setting collapses every run by default. */
export function mobileNativeChatToolRunInitialOpen(
  failedCallCount: number,
  collapseByDefault: boolean
): boolean {
  return !collapseByDefault && failedCallCount > 0
}

/** Whether steps list directly: an expanded turn does so, unless the setting keeps runs collapsed. */
export function mobileNativeChatToolRunFlat(flat: boolean, collapseByDefault: boolean): boolean {
  return flat && !collapseByDefault
}

/** The header line: a live run names its current step, unless collapse-by-default keeps the count summary. */
export function mobileNativeChatToolRunHeaderText({
  live,
  latestWords,
  sentence,
  fallbackLabel,
  collapseByDefault
}: {
  live: boolean
  latestWords: string | null
  sentence: string | null
  fallbackLabel: string
  collapseByDefault: boolean
}): { text: string; liveStep: boolean } {
  const liveStep = live && latestWords !== null && !collapseByDefault
  return {
    text: (liveStep ? latestWords : null) ?? sentence ?? fallbackLabel,
    liveStep
  }
}
