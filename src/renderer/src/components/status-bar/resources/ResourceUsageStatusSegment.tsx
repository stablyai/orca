import React, { useRef, useState } from 'react'
import { Popover, PopoverContent } from '@/components/ui/popover'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { useTranslate } from '@/i18n/use-translate'
import type { ResourcePtyEndAllConfirmation } from './pty/ResourcePtyPanel'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../composition/status-bar-context-menu-policy'
import { useResourceUsageStatusController } from './use-resource-usage-status-controller'
import { renderResourceUsageStatusTrigger } from './popover/resource-usage-status-trigger'

// The popover's tabs and confirmations load on the trigger's first hover or focus, so the closed segment stays light.
const loadPanel = () => import('./popover/ResourceUsagePopoverPanel')
const Panel = lazyWithPreload(
  () => loadPanel().then((module) => ({ default: module.ResourceUsagePopoverPanel })),
  { reloadKey: 'resource-usage-popover-panel' }
)
const Dialogs = lazyWithPreload(
  () => loadPanel().then((module) => ({ default: module.ResourceUsageDialogs })),
  { reloadKey: 'resource-usage-popover-panel' }
)
const preloadPanel = (): void => {
  Panel.preload()
  Dialogs.preload()
}

export const ResourceUsageStatusSegment = React.memo(
  function ResourceUsageStatusSegment(): React.JSX.Element {
    const t = useTranslate()
    const controller = useResourceUsageStatusController()
    const popoverRef = useRef<HTMLDivElement>(null)
    const [endAllConfirmation, setEndAllConfirmation] =
      useState<ResourcePtyEndAllConfirmation | null>(null)
    const {
      open,
      setOpen,
      killConfirm,
      spaceScanReady,
      recordFeatureInteraction,
      orphanCount,
      triggerSessionCount,
      commitToneClass,
      daemonUnreachable,
      resourceManagerTooltipLines,
      resourceManagerAriaLabel,
      takeChatOpenedClose
    } = controller
    // Mounted from the first open on, so a confirmation's close animation and focus return run.
    const [dialogsMounted, setDialogsMounted] = useState(open)
    if (open && !dialogsMounted) {
      setDialogsMounted(true)
    }

    return (
      <Popover
        open={open}
        onOpenChange={(nextOpen) => {
          if (nextOpen) {
            takeChatOpenedClose()
            recordFeatureInteraction('resource-manager')
          }
          setOpen(nextOpen)
        }}
      >
        {renderResourceUsageStatusTrigger(
          {
            daemonUnreachable,
            resourceManagerAriaLabel,
            spaceScanReady,
            commitToneClass,
            triggerSessionCount,
            orphanCount,
            resourceManagerTooltipLines,
            onIntent: preloadPanel
          },
          t
        )}

        <PopoverContent
          ref={popoverRef}
          side="top"
          align="end"
          sideOffset={8}
          {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
          className="flex h-[min(40rem,var(--radix-popover-content-available-height))] w-[26rem] max-w-[calc(100vw-2rem)] flex-col"
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => {
            if (takeChatOpenedClose()) {
              event.preventDefault()
            }
          }}
          // Why: activating a tab focuses xterm's DOM node; Radix would read that as focus-outside and close. Outside-click and Escape still close.
          onFocusOutside={(event) => event.preventDefault()}
          onInteractOutside={(event) => {
            if (killConfirm || endAllConfirmation) {
              event.preventDefault()
            }
          }}
        >
          <RecoverableRenderErrorBoundary
            boundaryId="status-bar.resource-usage-panel"
            surface="overlay"
            compact
            className="flex-1"
          >
            <Panel.WithFallback
              fallback={null}
              controller={controller}
              onConfirmEndAll={setEndAllConfirmation}
            />
          </RecoverableRenderErrorBoundary>
        </PopoverContent>
        {/* Why: hoisted to a sibling of PopoverContent — nested, the Dialog unmounts with the popover mid-interaction and the kill-confirm flow disappears. */}
        {dialogsMounted ? (
          <RecoverableRenderErrorBoundary
            boundaryId="status-bar.resource-usage-dialogs"
            surface="overlay"
            fallback={() => null}
          >
            <Dialogs.WithFallback
              fallback={null}
              controller={controller}
              endAllConfirmation={endAllConfirmation}
              setEndAllConfirmation={setEndAllConfirmation}
              popoverRef={popoverRef}
            />
          </RecoverableRenderErrorBoundary>
        ) : null}
      </Popover>
    )
  }
)
