import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import { CircleCheck, Image, MoreHorizontal, OctagonX } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { imageCopyFailedMessage } from '@/lib/clipboard/images/clipboard-image-copy'
import type {
  BrowserPageGrabAnnotations,
  BrowserPageGrabToastState
} from '../../describe-page/browser-page-types'

export function BrowserPageGrabToast({
  grabToast,
  grabToastTimerRef,
  dismissGrabToast,
  copyGrabScreenshot,
  setGrabToast
}: {
  grabToast: BrowserPageGrabToastState
  grabToastTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | undefined>
  dismissGrabToast: () => void
  copyGrabScreenshot: BrowserPageGrabAnnotations['copyGrabScreenshot']
  setGrabToast: Dispatch<SetStateAction<BrowserPageGrabToastState | null>>
}): React.JSX.Element {
  const t = useTranslate()
  const screenshotDataUrl = grabToast.payload?.screenshot?.dataUrl
  const hasScreenshot = Boolean(screenshotDataUrl?.startsWith('data:image/png;base64,'))
  return (
    <div
      role="status"
      className="absolute z-30 flex items-center motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-95 motion-safe:duration-150"
      style={{
        left: grabToast.x,
        top: grabToast.y,
        transform: grabToast.below
          ? 'translate(-50%, 8px)'
          : 'translate(-50%, -100%) translateY(-8px)',
        flexDirection: grabToast.below ? 'column' : 'column-reverse'
      }}
    >
      {/* Caret pointing toward the element; rotated square shares border + fill so pill and caret read as one shape. */}
      <div
        aria-hidden
        className={cn(
          'z-10 size-2 shrink-0 rotate-45 border-border bg-popover',
          grabToast.below ? '-mb-1 border-t border-l' : '-mt-1 border-r border-b'
        )}
      />
      <div
        className={cn(
          'flex items-center gap-1.5 rounded-full border border-border bg-popover shadow-floating',
          hasScreenshot ? 'py-1 pl-3 pr-1.5' : 'px-3 py-1.5',
          grabToast.type === 'success' ? 'text-popover-foreground' : 'text-destructive'
        )}
      >
        {grabToast.type === 'success' ? (
          <CircleCheck className="size-4 shrink-0 text-status-success" aria-hidden />
        ) : (
          <OctagonX className="size-4 shrink-0 text-destructive" aria-hidden />
        )}
        <span className="whitespace-nowrap text-sm font-semibold">{grabToast.message}</span>
        {hasScreenshot ? (
          <DropdownMenu
            onOpenChange={(open) => {
              if (open) {
                clearTimeout(grabToastTimerRef.current)
              } else {
                grabToastTimerRef.current = setTimeout(() => dismissGrabToast(), 1200)
              }
            }}
          >
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-xs-round"
                aria-label={t('auto.components.skills.SkillsPage.moreActions', 'More actions')}
              >
                <MoreHorizontal className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" sideOffset={4}>
              <DropdownMenuItem
                onSelect={() => {
                  const dataUrl = grabToast.payload?.screenshot?.dataUrl
                  if (dataUrl?.startsWith('data:image/png;base64,')) {
                    copyGrabScreenshot(dataUrl, (copied) =>
                      setGrabToast((prev) =>
                        prev
                          ? {
                              ...prev,
                              type: copied ? 'success' : 'error',
                              message: copied
                                ? t(
                                    'auto.components.browser.pane.BrowserPane.f30d2d35a7',
                                    'Screenshotted'
                                  )
                                : imageCopyFailedMessage()
                            }
                          : null
                      )
                    )
                  }
                }}
              >
                <Image className="size-3.5" />
                {t('auto.components.browser.pane.BrowserPane.1ded0d3168', 'Copy Screenshot')}
                <DropdownMenuShortcut>S</DropdownMenuShortcut>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
    </div>
  )
}
