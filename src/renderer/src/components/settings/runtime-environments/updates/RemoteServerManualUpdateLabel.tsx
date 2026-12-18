import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import { CircleHelp } from 'lucide-react'
import type { RemoteServerUpdateEntry } from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import {
  getRemoteServerManualUpdateHelp,
  getRemoteServerUpdatePhaseLabel,
  isOldTopodManualUpdate
} from './RemoteServerUpdateStatus'

const MANUAL_UPDATE_STEPS_URL =
  'https://topo.dev/docs/remote-servers#install-only-the-server-on-linux'
// Lets the pointer cross the gap from the icon into the help without closing it.
const HOVER_CLOSE_DELAY_MS = 150

/** "Manual update" plus a (?) whose help opens on hover, focus or click. */
export function RemoteServerManualUpdateLabel({
  entry
}: {
  entry: RemoteServerUpdateEntry
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const closeTimer = useRef<number | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const stepsLinkRef = useRef<HTMLAnchorElement | null>(null)
  // Escape from inside the help returns focus to the (?) without reopening it.
  const returnFocusOnClose = useRef(false)
  const suppressFocusOpen = useRef(false)

  const cancelClose = (): void => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }
  useEffect(() => cancelClose, [])
  const show = (): void => {
    cancelClose()
    setOpen(true)
  }
  const containsNode = (node: Node | null): boolean =>
    node !== null &&
    Boolean(contentRef.current?.contains(node) || triggerRef.current?.contains(node))
  const hideSoon = (): void => {
    cancelClose()
    closeTimer.current = window.setTimeout(() => {
      if (containsNode(document.activeElement)) {
        return
      }
      setOpen(false)
    }, HOVER_CLOSE_DELAY_MS)
  }
  const hideUnlessFocusStays = (event: React.FocusEvent): void => {
    const next = event.relatedTarget
    if (next instanceof Node && containsNode(next)) {
      return
    }
    hideSoon()
  }

  const helpIconLabel = t('settings.about.servers.manualHelpIcon', 'About manual update')
  const help = getRemoteServerManualUpdateHelp(entry, t)
  // The other manual cases' help already is the steps.
  const linkSteps = isOldTopodManualUpdate(entry) && !entry.managedOverSsh

  return (
    <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-muted-foreground">
      {getRemoteServerUpdatePhaseLabel('manual', t)}
      <Popover
        open={open}
        onOpenChange={(next) => {
          cancelClose()
          setOpen(next)
        }}
      >
        <PopoverTrigger asChild>
          <button
            ref={triggerRef}
            type="button"
            aria-label={helpIconLabel}
            className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            onPointerEnter={(event) => {
              if (event.pointerType !== 'touch') {
                show()
              }
            }}
            onPointerLeave={(event) => {
              if (event.pointerType !== 'touch') {
                hideSoon()
              }
            }}
            onFocus={() => {
              if (suppressFocusOpen.current) {
                suppressFocusOpen.current = false
                return
              }
              show()
            }}
            onBlur={hideUnlessFocusStays}
            onClick={(event) => {
              // Opening on hover already happened; Radix's toggle would close it again.
              event.preventDefault()
              event.stopPropagation()
              show()
              // Keyboard activation moves focus to the link, which the portaled help keeps out of tab order.
              if (event.detail === 0 && linkSteps) {
                requestAnimationFrame(() => stepsLinkRef.current?.focus())
              }
            }}
          >
            <CircleHelp className="size-3.5" />
          </button>
        </PopoverTrigger>
        <PopoverContent
          ref={contentRef}
          aria-label={helpIconLabel}
          side="top"
          align="end"
          sideOffset={4}
          className="max-w-[260px]"
          onPointerEnter={(event) => {
            if (event.pointerType !== 'touch') {
              show()
            }
          }}
          onPointerLeave={(event) => {
            if (event.pointerType !== 'touch') {
              hideSoon()
            }
          }}
          onEscapeKeyDown={() => {
            returnFocusOnClose.current = Boolean(
              contentRef.current?.contains(document.activeElement)
            )
          }}
          onBlur={hideUnlessFocusStays}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => {
            const shouldFocus = returnFocusOnClose.current
            returnFocusOnClose.current = false
            if (event.defaultPrevented) {
              return
            }
            event.preventDefault()
            if (shouldFocus) {
              suppressFocusOpen.current = true
              triggerRef.current?.focus()
            }
          }}
        >
          <div className="px-3 py-2 text-xs leading-5 whitespace-normal text-pretty">
            <p>{help}</p>
            {linkSteps ? (
              <p>
                <Button asChild variant="link-underlined" size="inlineInherit">
                  <a
                    ref={stepsLinkRef}
                    href={MANUAL_UPDATE_STEPS_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={openAppHttpLinkFromAnchor}
                  >
                    {t('settings.about.servers.howToUpdate', 'How to update')}
                  </a>
                </Button>
              </p>
            ) : null}
          </div>
        </PopoverContent>
      </Popover>
    </span>
  )
}
