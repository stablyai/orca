import { useCallback, useEffect, type ComponentProps } from 'react'
import { useAppStore } from '@/store'
import {
  clearRemoteBrowserFirstAddressFailure,
  useRemoteBrowserFirstAddressFailure
} from '@/lib/browser/navigation/remote-browser-failed-first-address'
import { useTranslate } from '@/i18n/use-translate'
import { BrowserLoadFailureOverlay } from '../navigate/browser-load-failure-overlay'
import { BrowserNewTabPage } from './BrowserNewTabPage'

/** A server page's new tab; a tab whose address never arrived names it and offers Retry instead. */
export function RemoteBrowserNewTabPage({
  browserPageId,
  blank,
  onOpenUrl,
  ...newTab
}: ComponentProps<typeof BrowserNewTabPage> & {
  browserPageId: string
  blank: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const failure = useRemoteBrowserFirstAddressFailure(browserPageId)
  const forget = useCallback(
    () =>
      clearRemoteBrowserFirstAddressFailure(
        useAppStore.getState().remoteBrowserPageHandlesByPageId[browserPageId]
      ),
    [browserPageId]
  )
  useEffect(() => {
    if (failure && !blank) {
      forget()
    }
  }, [failure, blank, forget])
  if (!blank) {
    return null
  }
  if (!failure) {
    return <BrowserNewTabPage {...newTab} onOpenUrl={onOpenUrl} />
  }
  // No automatic retry: the host may have opened the address without its answer reaching us.
  return (
    <BrowserLoadFailureOverlay
      loadError={
        failure.code === 0
          ? {
              ...failure,
              description: t(
                'browser.loadFailure.addressNotConfirmed',
                'Orca couldn’t confirm that the server opened this address.'
              )
            }
          : failure
      }
      onRetry={() => {
        forget()
        onOpenUrl(failure.validatedUrl)
      }}
    />
  )
}
