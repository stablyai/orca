import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { BackgroundLinkPage } from './background-link-page-reveal'
import type { OpenHttpLinkOptions } from './http-link-destinations'

// One id, so another background open replaces the toast instead of stacking a second one.
export const BACKGROUND_LINK_OPEN_TOAST_ID = 'http-link-background-open'

/** A background open changes nothing on screen, so say it happened and offer to bring it forward. */
export function showBackgroundLinkOpenToast(page: BackgroundLinkPage): void {
  toast(translate('browser.linkOpenedInBackground.title', 'Opened in background'), {
    id: BACKGROUND_LINK_OPEN_TOAST_ID,
    action: {
      label: translate('browser.linkOpenedInBackground.show', 'Show'),
      // Loaded on demand: revealing reads the store, which imports link routing.
      onClick: () => {
        void import('./background-link-page-reveal').then(({ revealBackgroundLinkPage }) =>
          revealBackgroundLinkPage(page)
        )
      }
    }
  })
}

/** An open's completion, wrapped to confirm the opened tab with the toast once it exists. Only a
 *  caller-requested background open does this; the setting's background opens stay quiet, as they always have. */
export function confirmingBackgroundLinkOpen(
  opts: Pick<OpenHttpLinkOptions, 'background' | 'onBrowserOpenComplete'>,
  worktreeId: string | null | undefined
): OpenHttpLinkOptions['onBrowserOpenComplete'] {
  const onComplete = opts.onBrowserOpenComplete
  if (opts.background !== true || !worktreeId) {
    return onComplete
  }
  return (result) => {
    onComplete?.(result)
    const { pageId } = result
    // Only an open that produced a page confirms: a refused, unsupported or superseded one reports
    // none, and must not replace the toast of an open that did.
    if (!pageId) {
      return
    }
    // Loaded on demand like Show: the page's tab and host live in the store.
    void import('./background-link-page-reveal').then(({ backgroundLinkPage }) => {
      const page = backgroundLinkPage(worktreeId, pageId)
      if (page) {
        showBackgroundLinkOpenToast(page)
      }
    })
  }
}
