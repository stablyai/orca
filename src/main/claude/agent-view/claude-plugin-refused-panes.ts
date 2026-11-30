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

/** Why this session has no plugin: its config folder refuses it, or the launch left it out for a
 *  refused folder and the session's folder is unknown (`policy`); or the launch left it out but the
 *  session runs under another, unrefused folder (`omitted`), after an in-shell account switch. The folder
 *  check also survives an Orca restart that kept the terminal alive. */
export function claudePluginMissingReason(
  paneKey: string,
  transcriptPath: string | undefined,
  support = claudeCliFlagSupport
): 'policy' | 'omitted' | null {
  // Claude writes transcripts to <config folder>/projects/<project>/<session>.jsonl.
  const at = transcriptPath ? transcriptPath.search(/[\\/]projects[\\/][^\\/]+[\\/][^\\/]+$/) : -1
  const folder = transcriptPath && at > 0 ? transcriptPath.slice(0, at) : undefined
  if (
    folder &&
    support.sideloadRefused?.({ env: {}, cwd: folder, accountConfigDir: folder }) === true
  ) {
    return 'policy'
  }
  if (!refusedPanes.has(paneKey)) {
    return null
  }
  return folder ? 'omitted' : 'policy'
}
