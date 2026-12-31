import { BrowserError } from '../../../browser/browser-error'
import { agentBrowserResultMintsRefs } from '../../../browser/agent-browser/protocol/agent-browser-batch-command'
import { passthroughElementArgs } from '../../../browser/agent-browser/protocol/agent-browser-passthrough-elements'
import { isSnapshotRef } from '../../../browser/agent-browser/session-routing/snapshot-ref-pages'
import { isPlainRecord } from '#shared/validation/plain-record'
import { parseShellArgs } from '#shared/shell-args'

/** A snapshot, or an action that reported the page lines it changed, gave the agent new refs. */
export function handsOutRefs(result: unknown): boolean {
  return (
    agentBrowserResultMintsRefs(result) ||
    (isPlainRecord(result) && isPlainRecord(result.effects) && isPlainRecord(result.effects.page))
  )
}

/**
 * Refs are numbered per page, so one from another tab would match an unrelated element here. Checked
 * where Orca fills in the page: past this point it looks like the agent named that page itself.
 */
export function assertRefsFromPage(
  params: Record<string, unknown>,
  refsPage: string | null,
  page: string
): void {
  if (refsPage === null || refsPage === page) {
    return
  }
  const ref = elementsOf(params).find(isSnapshotRef)
  if (ref) {
    throw new BrowserError(
      'browser_stale_ref',
      `Your latest snapshot was of page ${refsPage}, not your own tab (page ${page}), so ${ref} may point at the wrong element. Run snapshot to get refs for page ${page}, or pass --page ${refsPage} if ${ref} came from that page's snapshot.`
    )
  }
}

function elementsOf(params: Record<string, unknown>): string[] {
  const named = [params.element, params.selector, params.from, params.to].filter(
    (value) => typeof value === 'string'
  )
  return typeof params.command === 'string' ? [...named, ...commandElements(params.command)] : named
}

function commandElements(command: string): string[] {
  try {
    return passthroughElementArgs(parseShellArgs(command.trim()))
  } catch {
    // The command itself reports an unclosed quote.
    return []
  }
}
