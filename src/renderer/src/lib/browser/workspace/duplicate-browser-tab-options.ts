import type { AppState } from '@/store/types'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'

export function buildDuplicatedBrowserTabOptions(
  source: Pick<BrowserWorkspace, 'title' | 'sessionProfileId' | 'sessionPartition'>
): {
  title: string
  sessionProfileId: string | null
  sessionPartition: string | null
} {
  return {
    title: source.title,
    sessionProfileId: source.sessionProfileId ?? null,
    sessionPartition: source.sessionPartition ?? null
  }
}

export function resolveDuplicatedRemoteBrowserProfileId(
  state: Pick<AppState, 'remoteBrowserPageHandlesByPageId'>,
  source: Pick<BrowserWorkspace, 'activePageId' | 'pageIds' | 'sessionProfileId'>
): string {
  const pageId = source.activePageId ?? source.pageIds?.[0]
  const handle = pageId ? state.remoteBrowserPageHandlesByPageId[pageId] : undefined
  if (handle && !handle.staged && !handle.restoredFromSession) {
    return handle.browserProfileId ?? 'default'
  }
  return handle?.browserProfileId ?? source.sessionProfileId ?? 'default'
}
