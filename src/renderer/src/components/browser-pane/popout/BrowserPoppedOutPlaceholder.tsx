import { AppWindow } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { returnBrowserPageFromSeparateWindow } from './browser-page-popout-control'

/** Stands in for a page whose guest now lives in its own window. */
export function BrowserPoppedOutPlaceholder({
  pageId,
  isActive
}: {
  pageId: string
  isActive: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      data-browser-popped-out-page-id={pageId}
      className={
        isActive
          ? 'absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-background px-6 text-center'
          : 'hidden'
      }
    >
      <AppWindow className="size-5 text-muted-foreground" />
      <p className="text-sm text-muted-foreground">
        {t('browser.popout.placeholderTitle', 'This page is open in a separate window')}
      </p>
      <Button
        size="sm"
        variant="outline"
        onClick={() => returnBrowserPageFromSeparateWindow(pageId)}
      >
        {t('browser.popout.return', 'Return')}
      </Button>
    </div>
  )
}
