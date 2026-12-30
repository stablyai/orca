import { useEffect } from 'react'
import { OverlayBoundary } from '@/app-shell/root-surfaces/app-root-surface-boundaries'
import { lazyWithLocalRetry } from '@/app-shell/startup/lazy-with-retry'
import { useTranslate } from '@/i18n/use-translate'
import {
  startBrowserAgentPreview,
  useBrowserAgentPreviewHasCards
} from './browser-agent-preview-store'

const BrowserAgentPreviewLayer = lazyWithLocalRetry(() => import('./BrowserAgentPreviewLayer'), {
  reloadKey: 'overlay.browser-agent-preview'
})

/** Always mounted at the root; loads the floating deck only once an agent drives a page off screen. */
export function BrowserAgentPreviewHost(): React.JSX.Element | null {
  const t = useTranslate()
  useEffect(() => startBrowserAgentPreview(), [])
  const hasCards = useBrowserAgentPreviewHasCards()
  return hasCards ? (
    <OverlayBoundary
      boundaryId="overlay.browser-agent-preview"
      resetKey={hasCards}
      title={t('browser.agentPreview.errorTitle', 'The browser preview hit an error.')}
      description={t(
        'browser.agentPreview.errorDescription',
        'Retry the preview; the agent keeps working in its browser tab.'
      )}
    >
      <BrowserAgentPreviewLayer fallback={null} recoveryEnabled={false} />
    </OverlayBoundary>
  ) : null
}
