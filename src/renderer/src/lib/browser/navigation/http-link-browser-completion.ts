import { showBrowserOpenFailure } from '../workspace/workspace-browser-open-failure-toast'
import type { OpenHttpLinkOptions } from './http-link-destinations'

export function settleHttpLinkBrowserOpen(
  opening: Promise<string | null | void>,
  reveal: { dispose: () => void },
  background: boolean,
  onComplete?: OpenHttpLinkOptions['onBrowserOpenComplete']
): void {
  void opening
    .catch((error) => {
      showBrowserOpenFailure(error)
      return null
    })
    .then((pageId) => onComplete?.({ pageId: pageId ?? null, background }))
    .catch(showBrowserOpenFailure)
    .finally(reveal.dispose)
}
