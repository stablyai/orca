import { useAppStore } from '../../../../store/index'
import { hasActiveBrowserPageDownload } from '../../navigate/browser-page-download-activity'
import { browserPageNeedsPaintRetention } from './browser-page-paint-retention-terms'
import { browserGuestActivity } from '@/lib/browser/guest/browser-guest-activity'
import { isBrowserPageRendererRecoveryPending } from '@/lib/browser/guest/webview-registry'

export function browserPageVetoesGuestEviction(pageId: string): boolean {
  const protection = browserGuestActivity.get(pageId)?.protection
  const state = useAppStore.getState()
  return (
    (protection !== undefined && protection !== 'discardable') ||
    isBrowserPageRendererRecoveryPending(pageId) ||
    browserPageNeedsPaintRetention(pageId) ||
    hasActiveBrowserPageDownload(pageId) ||
    Boolean(state.browserAudiblePageIds[pageId])
  )
}
