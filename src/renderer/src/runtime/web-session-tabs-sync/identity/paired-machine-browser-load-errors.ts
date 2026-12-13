import type { BrowserLoadError } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { browserLoadErrorsEqual } from '../../../../../shared/browser/navigation/browser-load-failure'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { pairedMachinePages, type PairedMachinePagesState } from './paired-machine-pages'

/** A WSL host's page loads on the paired machine that renders it, so only that machine knows its load
 *  error. The machine sends a desktop no rows of its servers' pages, only their errors by page id;
 *  taken only for pages of a WSL host relayed through that same machine. Each change, by local page id. */
export function pairedMachineBrowserLoadErrorChanges(
  state: PairedMachinePagesState,
  snapshot: RuntimeMobileSessionTabsResult,
  environmentId: string,
  ownerEnvironmentId: string
): [pageId: string, loadError: BrowserLoadError | null][] {
  const errorByPageId = snapshot.hostedBrowserLoadErrors ?? {}
  const changes: [string, BrowserLoadError | null][] = []
  for (const { page, remotePageId } of pairedMachinePages(
    state,
    snapshot,
    environmentId,
    ownerEnvironmentId
  )) {
    // Absent: loaded, as a row omits it.
    const loadError = Object.hasOwn(errorByPageId, remotePageId)
      ? (errorByPageId[remotePageId] ?? null)
      : null
    if (!browserLoadErrorsEqual(page.loadError, loadError)) {
      changes.push([page.id, loadError])
    }
  }
  return changes
}
