const MAX_PANES = 512

// Panes whose latest launch left Orca's plugin out because managed settings refuse it.
const refusedPanes = new Set<string>()

export function markClaudePluginRefusedPane(paneKey: string | undefined, refused: boolean): void {
  if (!paneKey) {
    return
  }
  refusedPanes.delete(paneKey)
  if (!refused) {
    return
  }
  refusedPanes.add(paneKey)
  for (const stale of refusedPanes) {
    if (refusedPanes.size <= MAX_PANES) {
      break
    }
    refusedPanes.delete(stale)
  }
}

export function claudePluginRefusedForPane(paneKey: string): boolean {
  return refusedPanes.has(paneKey)
}
