import type { AppState } from '@/store/types'
import { findPage, findWorkspace } from '@/store/slices/browser/pages/browser-page-records'
import type { BrowserPopoutSnapshot } from '../../../../../shared/browser/popout/browser-page-popout'

export function buildBrowserPopoutSnapshot(
  state: Pick<
    AppState,
    | 'browserPagesByWorkspace'
    | 'browserTabsByWorktree'
    | 'browserAnnotationsByPageId'
    | 'browserCertificateFailuresByPageId'
  >,
  pageId: string
): BrowserPopoutSnapshot | null {
  const page = findPage(state.browserPagesByWorkspace, pageId)
  const workspace = page ? findWorkspace(state.browserTabsByWorktree, page.workspaceId) : null
  if (!page || !workspace) {
    return null
  }
  return {
    pageId,
    page,
    workspace,
    annotations: state.browserAnnotationsByPageId[pageId] ?? [],
    certificateFailure: state.browserCertificateFailuresByPageId[pageId] ?? null
  }
}
