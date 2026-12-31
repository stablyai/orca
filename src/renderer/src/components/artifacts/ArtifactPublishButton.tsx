import { useRef, useState, type RefObject } from 'react'
import { Loader2, Share2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { ArtifactPublishPanel } from './ArtifactPublishPanel'
import type { ArtifactRequestSource } from './artifact-publish-flow'
import { useArtifactPublishing } from './use-artifact-publishing'
import { useDismissOnEmbeddedPageFocus } from './use-dismiss-on-embedded-page-focus'

export function ArtifactPublishButton({
  sourceKey,
  createRequest,
  className,
  variant = 'ghost',
  size = 'icon-sm',
  disabled,
  anchorRef,
  open: controlledOpen,
  onOpenChange
}: {
  sourceKey: string
  createRequest: ArtifactRequestSource
  className?: string
  /** For a toolbar whose other buttons use a different style. */
  variant?: React.ComponentProps<typeof Button>['variant']
  size?: React.ComponentProps<typeof Button>['size']
  disabled?: boolean
} & (
  | { anchorRef?: never; open?: never; onOpenChange?: never }
  | {
      anchorRef?: RefObject<HTMLButtonElement | null>
      open: boolean
      onOpenChange: (open: boolean) => void
    }
)): React.JSX.Element {
  const t = useTranslate()
  const [ownOpen, setOwnOpen] = useState(false)
  const open = controlledOpen ?? ownOpen
  const setOpen = onOpenChange ?? setOwnOpen
  const popoverContentRef = useRef<HTMLDivElement>(null)
  const state = useArtifactPublishing({ sourceKey, createRequest, open, disabled })
  const { publishing, publishedLink, busy, blocked, clearHeld } = state
  const dismissedByExternalFocusRef = useDismissOnEmbeddedPageFocus(open && !busy, setOpen)

  const label = t('auto.components.artifacts.ArtifactPublishButton.a4a49da6af', 'Share as artifact')
  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        if (!busy) {
          clearHeld()
          setOpen(nextOpen)
        }
      }}
    >
      {anchorRef ? (
        <PopoverAnchor
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: DOM refs are transiently null before mount, though Radix's virtualRef type omits that lifecycle state.
          virtualRef={anchorRef as RefObject<HTMLButtonElement>}
        />
      ) : (
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant={variant}
                size={size}
                className={cn('shrink-0', className)}
                disabled={blocked}
                aria-label={label}
              >
                {publishing ? <Loader2 className="animate-spin" /> : <Share2 />}
              </Button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {label}
          </TooltipContent>
        </Tooltip>
      )}

      <PopoverContent
        ref={popoverContentRef}
        tabIndex={-1}
        align="end"
        sideOffset={6}
        className="w-80 p-0"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          popoverContentRef.current?.focus({ preventScroll: true })
        }}
        onCloseAutoFocus={(event) => {
          if (dismissedByExternalFocusRef.current) {
            dismissedByExternalFocusRef.current = false
            event.preventDefault()
            return
          }
          if (!anchorRef) {
            return
          }
          event.preventDefault()
          anchorRef.current?.focus({ preventScroll: true })
        }}
      >
        <div className="space-y-1 border-b border-border/60 px-4 py-3.5">
          <h3 className="text-sm font-semibold">
            {t('auto.components.artifacts.ArtifactPublishButton.confirmTitle', 'Share as artifact')}
          </h3>
          <p className="text-xs leading-5 text-muted-foreground">
            {publishedLink
              ? t(
                  'auto.components.artifacts.ArtifactPublishButton.publishedDescription',
                  'Anyone with this link can view the shared file.'
                )
              : t(
                  'auto.components.artifacts.ArtifactPublishButton.confirmDescription',
                  'This publishes the current file at a link anyone with the URL can view.'
                )}
          </p>
        </div>

        <div className="space-y-3 p-4">
          <ArtifactPublishPanel publishing={state} onLeave={() => setOpen(false)} />
        </div>
      </PopoverContent>
    </Popover>
  )
}
