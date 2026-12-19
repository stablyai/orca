import React from 'react'
import { restoreFocusOnClose } from '@/lib/overlay-interaction/overlay-focus-ownership'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import { useTranslate } from '@/i18n/use-translate'
import { DaemonActionDialog } from '../../../shared/useDaemonActions'
import type { ResourcePtyEndAllConfirmation } from '../pty/ResourcePtyPanel'
import type { useResourceUsageStatusController } from '../use-resource-usage-status-controller'
import { renderResourceUsageKillDialog } from './resource-usage-kill-dialog'

/** The Resource Manager's confirmations; mounted once the popover first opens, so each keeps its close animation and focus return. */
export function ResourceUsageDialogs({
  controller,
  endAllConfirmation,
  setEndAllConfirmation,
  popoverRef
}: {
  controller: ReturnType<typeof useResourceUsageStatusController>
  endAllConfirmation: ResourcePtyEndAllConfirmation | null
  setEndAllConfirmation: (confirmation: ResourcePtyEndAllConfirmation | null) => void
  popoverRef: React.RefObject<HTMLDivElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  const { killConfirm, setKillConfirm, killing, runKillConfirmed, daemonActions } = controller
  return (
    <>
      {/* Why: hoisted to a sibling of PopoverContent — nested, the Dialog unmounts with the popover mid-interaction and the kill-confirm flow disappears. */}
      {renderResourceUsageKillDialog(
        {
          killConfirm,
          setKillConfirm,
          killing,
          runKillConfirmed
        },
        t
      )}
      <Dialog
        open={endAllConfirmation !== null}
        onOpenChange={(next) => {
          if (!next) {
            setEndAllConfirmation(null)
          }
        }}
      >
        <DialogContent
          size="confirm"
          initialFocus="cancel"
          className="z-[80]"
          overlayClassName="z-[80]"
          onCloseAutoFocus={(event) =>
            restoreFocusOnClose(event, () => {
              popoverRef.current
                ?.querySelector<HTMLElement>('[data-resource-pty-body]')
                ?.focus({ preventScroll: true })
            })
          }
        >
          <DialogHeader>
            <DialogTitle>
              {t('resourceManager.pty.endAllConfirmTitle', 'End all terminals?')}
            </DialogTitle>
            <DialogDescription>
              {!!endAllConfirmation?.runningCount && (
                <>
                  {t(
                    'resourceManager.pty.endAllRunningCount',
                    '{{count}} sessions are running agents or other programs.',
                    {
                      count: endAllConfirmation.runningCount,
                      defaultValue_one: '{{count}} session is running an agent or another program.'
                    }
                  )}{' '}
                </>
              )}
              {!!endAllConfirmation?.unverifiableCount && (
                <>
                  {t(
                    'resourceManager.pty.endAllUnverifiableCount',
                    "Couldn't check for running work in {{count}} terminals.",
                    {
                      count: endAllConfirmation.unverifiableCount,
                      defaultValue_one: "Couldn't check for running work in {{count}} terminal."
                    }
                  )}{' '}
                </>
              )}
              {t(
                'resourceManager.pty.endAllConfirmWarning',
                'Ending these terminals stops their processes and can lose unsaved work.'
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogCancel />
            <Button
              variant="destructive"
              size="sm"
              disabled={
                controller.localPtyInventory.sessionsError || controller.localPtyInventory.rereading
              }
              onClick={() => {
                if (endAllConfirmation) {
                  setEndAllConfirmation(null)
                  endAllConfirmation.confirm()
                }
              }}
            >
              {t('resourceManager.pty.endAll', 'End all')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <DaemonActionDialog api={daemonActions} />
    </>
  )
}
