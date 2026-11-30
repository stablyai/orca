import { claudeCliFlagSupport } from '../cli-capabilities/claude-cli-flag-support'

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

/** The pane's launch left the plugin out, or the session's own config folder refuses it; the
 *  folder check also survives an Orca restart that kept the terminal alive. */
export function claudePluginRefusedForPane(
  paneKey: string,
  transcriptPath: string | undefined,
  support = claudeCliFlagSupport
): boolean {
  if (refusedPanes.has(paneKey)) {
    return true
  }
  // Claude writes transcripts to <config folder>/projects/<project>/<session>.jsonl.
  const at = transcriptPath ? transcriptPath.search(/[\\/]projects[\\/][^\\/]+[\\/][^\\/]+$/) : -1
  if (!transcriptPath || at <= 0) {
    return false
  }
  const folder = transcriptPath.slice(0, at)
  return support.sideloadRefused?.({ env: {}, cwd: folder, accountConfigDir: folder }) === true
}
