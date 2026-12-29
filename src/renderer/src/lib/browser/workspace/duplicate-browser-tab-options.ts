import type { AppState } from '@/store/types'
import type {
  BrowserPageDocLocation,
  BrowserWorkspace
} from '../../../../../shared/browser/workspaces/browser-workspace-types'

export function buildDuplicatedBrowserTabOptions(
  source: Pick<BrowserWorkspace, 'title' | 'sessionProfileId' | 'sessionPartition' | 'docLocation'>
): {
  title: string
  sessionProfileId: string | null
  sessionPartition: string | null
  docLocation?: BrowserPageDocLocation
  browserRuntimeEnvironmentId?: null
} {
  return {
    title: source.title,
    sessionProfileId: source.sessionProfileId ?? null,
    sessionPartition: source.sessionPartition ?? null,
    // A document preview's stored URL is an inert blank; its file reference keeps the copy on the document.
    ...(source.docLocation
      ? { docLocation: source.docLocation, browserRuntimeEnvironmentId: null }
      : {})
  }
}

export function resolveDuplicatedRemoteBrowserProfileId(
  state: Pick<AppState, 'remoteBrowserPageHandlesByPageId'>,
  source: Pick<BrowserWorkspace, 'activePageId' | 'pageIds' | 'sessionProfileId'>
): string {
  const pageId = source.activePageId ?? source.pageIds?.[0]
  const handle = pageId ? state.remoteBrowserPageHandlesByPageId[pageId] : undefined
  return handle && !handle.staged && !handle.restoredFromSession
    ? (handle.browserProfileId ?? 'default')
    : (handle?.browserProfileId ?? source.sessionProfileId ?? 'default')
}
