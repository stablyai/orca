import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { OpenHttpLinkOptions } from './http-link-destinations'

// One id, so another background open replaces the toast instead of stacking a second one.
export const BACKGROUND_LINK_OPEN_TOAST_ID = 'http-link-background-open'

export type BackgroundLinkOpenTarget = {
  /** The workspace whose browser holds the page. */
  worktreeId: string
  /** The page, when it renders on this desktop. */
  pageId: string | null
}

/** A background open changes nothing on screen, so say it happened and offer to bring it forward. */
export function showBackgroundLinkOpenToast(target: BackgroundLinkOpenTarget): void {
  toast(translate('browser.linkOpenedInBackground.title', 'Opened in background'), {
    id: BACKGROUND_LINK_OPEN_TOAST_ID,
    action: {
      label: translate('browser.linkOpenedInBackground.show', 'Show'),
      // Loaded on demand: revealing reads the store, which imports link routing.
      onClick: () => {
        void import('./background-link-page-reveal').then(({ revealBackgroundLinkPage }) =>
          revealBackgroundLinkPage(target)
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
    showBackgroundLinkOpenToast({ worktreeId, pageId: result.pageId })
  }
}
