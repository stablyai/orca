import { showBrowserOpenFailure } from '../workspace/workspace-browser-open-failure-toast'
import type { OpenHttpLinkOptions } from './http-link-destinations'

export function settleHttpLinkBrowserOpen(
  opening: Promise<string | null | void>,
  reveal: { dispose: () => void },
  background: boolean,
  onComplete?: OpenHttpLinkOptions['onBrowserOpenComplete'],
  canContinue?: () => boolean
): void {
  const reportFailure = (error: unknown): void => {
    if (canContinue?.() !== false) {
      showBrowserOpenFailure(error)
    }
  }
  void opening
    .catch((error) => {
      reportFailure(error)
      return null
    })
    .then((pageId) => {
      if (canContinue?.() !== false) {
        onComplete?.({ pageId: pageId ?? null, background })
      }
    })
    .catch(reportFailure)
    .finally(reveal.dispose)
}
