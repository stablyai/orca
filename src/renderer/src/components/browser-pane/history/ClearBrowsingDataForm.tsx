import { useEffect, useId, useState } from 'react'
import { findBrowserClientPageWebview } from '../host-guest/client-pages/browser-client-page-renderer-installation'
import { webviewRegistry } from '../host-guest/webview-registry'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'

async function clearGuestData(pageId: string, cookies: boolean, cache: boolean): Promise<string> {
  // Client-hosted guests live in the retained page registry, not webviewRegistry.
  const guestPartition =
    webviewRegistry.get(pageId)?.getAttribute('partition') ??
    findBrowserClientPageWebview(pageId)?.getAttribute('partition')
  if (!guestPartition) {
    throw new Error('Browser guest unavailable')
  }
  return window.api.browser.clearBrowsingData({
    partition: guestPartition,
    browserPageId: pageId,
    cookies,
    cache
  })
}

export function ClearBrowsingDataForm({
  pageId,
  onClearHistory,
  onClose
}: {
  pageId: string
  onClearHistory: (partition: string) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [cookies, setCookies] = useState(false)
  const [cache, setCache] = useState(false)
  const [history, setHistory] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [showClearing, setShowClearing] = useState(false)
  const optionIdPrefix = useId()
  const canClear = !busy && (cookies || cache || history)
  useEffect(() => {
    if (!busy) {
      setShowClearing(false)
      return
    }
    // Fast local clears stay quiet; slower ones get the label swap.
    const timer = setTimeout(() => setShowClearing(true), 200)
    return () => clearTimeout(timer)
  }, [busy])
  const clear = async (): Promise<void> => {
    setBusy(true)
    setError(false)
    try {
      const partition = await clearGuestData(pageId, cookies, cache)
      if (history) {
        onClearHistory(partition)
      }
      onClose()
    } catch {
      setError(true)
    }
    setBusy(false)
  }
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent size="compact" scrollable showCloseButton={false}>
        <DialogHeader>
          <DialogTitle size="compact">
            {t('browser.clearData.title', 'Clear browsing data')}
          </DialogTitle>
          <DialogDescription size="compact">
            {t(
              'browser.clearData.scope',
              'Clear saved data for this browser profile, from all time.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-xs">
          {[
            {
              id: 'cookies',
              checked: cookies,
              set: setCookies,
              label: t('browser.clearData.cookies', 'Cookies and site data'),
              description: t(
                'browser.clearData.cookiesDescription',
                'Signs you out of sites in this profile.'
              )
            },
            {
              id: 'cache',
              checked: cache,
              set: setCache,
              label: t('browser.clearData.cache', 'Cached images and files')
            },
            {
              id: 'history',
              checked: history,
              set: setHistory,
              label: t('browser.clearData.history', 'Browsing history'),
              description: t(
                'browser.clearData.legacyHistory',
                'Older entries are managed in History.'
              )
            }
          ].map((option) => {
            const optionId = `${optionIdPrefix}-${option.id}`
            return (
              <div key={option.id} className="flex w-full items-start gap-2">
                <Checkbox
                  id={optionId}
                  checked={option.checked}
                  disabled={busy}
                  onCheckedChange={(value) => option.set(value === true)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && canClear) {
                      void clear()
                    }
                  }}
                  aria-describedby={option.description ? `${optionId}-description` : undefined}
                />
                <span className="min-w-0 flex-1">
                  <Label htmlFor={optionId} variant="dialog-field" className="block cursor-pointer">
                    {option.label}
                  </Label>
                  {option.description && (
                    <span
                      id={`${optionId}-description`}
                      className="mt-0.5 block text-muted-foreground"
                    >
                      {option.description}
                    </span>
                  )}
                </span>
              </div>
            )
          })}
        </div>
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {t(
              'browser.clearData.error',
              'Could not finish clearing data. Reopen this browser page and try again. Some data may already be cleared.'
            )}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" size="sm" disabled={busy} onClick={onClose}>
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button
            variant="destructive"
            size="sm"
            className="w-24"
            disabled={!canClear}
            onClick={() => void clear()}
          >
            {showClearing
              ? t('browser.clearData.clearing', 'Clearing…')
              : t('browser.clearData.clear', 'Clear data')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
