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

/** `policy` only when the session's own host and config folder are known to refuse the plugin; `omitted`
 *  when the pane's launch left it out but this session's folder isn't proven refused. `hostKey` is `null` for
 *  SSH panes, whose launches never leave the plugin out. The folder check also survives an Orca restart. */
export function claudePluginMissingReason(
  paneKey: string,
  transcriptPath: string | undefined,
  hostKey: string | undefined | null,
  support = claudeCliFlagSupport
): 'policy' | 'omitted' | null {
  if (hostKey === null) {
    return null
  }
  const folder = claudeTranscriptConfigFolder(transcriptPath)
  if (
    folder &&
    support.sideloadRefused?.({ env: {}, cwd: folder, hostKey, accountConfigDir: folder }) === true
  ) {
    return 'policy'
  }
  return refusedPanes.has(paneKey) ? 'omitted' : null
}

// Claude writes transcripts to <config folder>/projects/<project>/<session>.jsonl.
function claudeTranscriptConfigFolder(transcriptPath: string | undefined): string | undefined {
  const at = transcriptPath?.search(/[\\/]projects[\\/][^\\/]+[\\/][^\\/]+$/) ?? -1
  if (!transcriptPath || at < 0) {
    return undefined
  }
  const folder = transcriptPath.slice(0, at)
  // A drive or filesystem root keeps its separator, or `C:` would resolve against the current folder.
  return /^[A-Za-z]:$/.test(folder) || folder === '' ? transcriptPath.slice(0, at + 1) : folder
}
