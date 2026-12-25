import React, { useId, useState } from 'react'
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
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { Automation } from '../../../../../shared/automations/automation-definition'
import type {
  ExternalAutomationJob,
  ExternalAutomationManager
} from '../../../../../shared/automations/external/external-automation'
import { getExternalAutomationScheduleDisplay } from '../external/external-automation-schedule-display'
import { getExternalProviderLabel } from '../external/external-automation-display'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'

/** What the dialog names: an automation, with where its runs work when it knows (the Automations page). */
export type AutomationDeleteTarget = Pick<Automation, 'name'> &
  Partial<Pick<Automation, 'workspaceMode'>>

// Keeps the name in place while the closed dialog fades out.
function useLastTarget<T>(target: T | null): T | null {
  const [last, setLast] = useState(target)
  if (target !== null && target !== last) {
    setLast(target)
  }
  return target ?? last
}

export function AutomationDeleteDialog({
  deleteTarget,
  dontAskDeleteAgain,
  confirmButtonRef,
  onOpenChange,
  onDontAskAgainToggle,
  onCancel,
  onConfirm,
  onCloseAutoFocus,
  confirmDisabledReason
}: {
  deleteTarget: AutomationDeleteTarget | null
  dontAskDeleteAgain: boolean
  confirmButtonRef: React.RefObject<HTMLButtonElement | null>
  onOpenChange: (open: boolean) => void
  onDontAskAgainToggle: () => void
  onCancel: () => void
  onConfirm: () => void
  /** Where focus goes once it closes; Radix returns it to the opener otherwise. */
  onCloseAutoFocus?: (event: Event) => void
  /** Delete can't run now, and why (its host is offline); Cancel still closes. */
  confirmDisabledReason?: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const reasonId = useId()
  const checkboxId = useId()
  const shownTarget = useLastTarget(deleteTarget)
  const confirm = (
    <Button
      ref={confirmButtonRef}
      variant="destructive"
      size="sm"
      disabled={Boolean(confirmDisabledReason)}
      aria-describedby={confirmDisabledReason ? reasonId : undefined}
      onClick={onConfirm}
    >
      {t('auto.components.automations.AutomationsPage.15e0bfb13b', 'Delete')}
    </Button>
  )
  return (
    <Dialog open={deleteTarget !== null} onOpenChange={onOpenChange}>
      <DialogContent
        size="confirm"
        scrollable
        showCloseButton
        onOpenAutoFocus={(event) => {
          // A disabled Delete can't take focus, so leave it to the first enabled control.
          if (confirmDisabledReason) {
            return
          }
          event.preventDefault()
          confirmButtonRef.current?.focus()
        }}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">
            {t('common.deleteNamed', 'Delete “{{name}}”?', { name: shownTarget?.name ?? '' })}
          </DialogTitle>
          <DialogDescription>
            {shownTarget?.workspaceMode
              ? t(
                  'auto.components.automations.AutomationsPage.deleteAutomationDescription',
                  'Deletes its run history. Workspaces stay.'
                )
              : t('bots.automations.deleteDescription', 'Deletes its run history.')}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter
          start={
            <div className="flex items-center gap-2">
              <Checkbox
                id={checkboxId}
                checked={dontAskDeleteAgain}
                onCheckedChange={onDontAskAgainToggle}
              />
              <Label htmlFor={checkboxId} variant="dialog-muted">
                {t('auto.components.confirmation.dialog.92bac3217e', "Don't ask again")}
              </Label>
            </div>
          }
        >
          <Button variant="ghost" size="sm" onClick={onCancel}>
            {t('auto.components.automations.AutomationsPage.73f630b49d', 'Cancel')}
          </Button>
          {confirmDisabledReason ? (
            // A disabled button takes no pointer, so its wrapper shows why, and repeats the footer's
            // button rules, which reach only its direct children.
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="inline-flex max-w-full cursor-not-allowed [&>[data-slot=button]]:h-auto [&>[data-slot=button]]:min-h-8 [&>[data-slot=button]]:max-w-full [&>[data-slot=button]]:py-1.5 [&>[data-slot=button]]:text-center [&>[data-slot=button]]:text-[13px] [&>[data-slot=button]]:whitespace-normal [&>[data-slot=button]]:[overflow-wrap:anywhere]">
                  {confirm}
                </span>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {confirmDisabledReason}
              </TooltipContent>
            </Tooltip>
          ) : (
            confirm
          )}
          {confirmDisabledReason ? (
            <span id={reasonId} hidden>
              {confirmDisabledReason}
            </span>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export type BulkAutomationDeleteItem = {
  key: string
  name: string
}

export function BulkAutomationDeleteDialog({
  automations,
  confirmButtonRef,
  onOpenChange,
  onCancel,
  onConfirm
}: {
  automations: readonly BulkAutomationDeleteItem[] | null
  confirmButtonRef: React.RefObject<HTMLButtonElement | null>
  onOpenChange: (open: boolean) => void
  onCancel: () => void
  onConfirm: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const count = automations?.length ?? 0
  return (
    <Dialog open={automations !== null && count > 0} onOpenChange={onOpenChange}>
      <DialogContent
        surface="security"
        className="max-w-md"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          confirmButtonRef.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle size="compact">
            {t('automations.bulk.deleteTitle', 'Delete {{count}} automations', {
              count,
              defaultValue_one: 'Delete {{count}} automation'
            })}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {t(
              'automations.bulk.deleteDescription',
              'Delete these {{count}} automations and their run history. Workspaces created by previous runs are not deleted.',
              {
                count,
                defaultValue_one:
                  'Delete this automation and its run history. Workspaces created by previous runs are not deleted.'
              }
            )}
          </DialogDescription>
        </DialogHeader>
        {automations && count > 0 ? (
          <ul className="scrollbar-sleek max-h-48 divide-y divide-border/50 overflow-auto rounded-md border border-border/70 bg-muted/35 px-3 py-1 text-xs">
            {automations.map((automation) => (
              <li key={automation.key} className="break-all py-1.5 font-medium text-foreground">
                {automation.name}
              </li>
            ))}
          </ul>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            {t('auto.components.automations.AutomationsPage.73f630b49d', 'Cancel')}
          </Button>
          <Button ref={confirmButtonRef} variant="destructive" onClick={onConfirm}>
            <Trash2 className="size-4" />
            {t('automations.bulk.deleteConfirm', 'Delete {{count}}', {
              count,
              defaultValue_one: 'Delete {{count}}'
            })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function ExternalAutomationDeleteDialog({
  externalDeleteTarget,
  confirmButtonRef,
  onOpenChange,
  onCancel,
  onConfirm
}: {
  externalDeleteTarget: {
    manager: ExternalAutomationManager
    job: ExternalAutomationJob
  } | null
  confirmButtonRef: React.RefObject<HTMLButtonElement | null>
  onOpenChange: (open: boolean) => void
  onCancel: () => void
  onConfirm: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const shownTarget = useLastTarget(externalDeleteTarget)
  return (
    <Dialog open={externalDeleteTarget !== null} onOpenChange={onOpenChange}>
      <DialogContent
        size="confirm"
        scrollable
        showCloseButton
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          confirmButtonRef.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">
            {t('common.deleteNamed', 'Delete “{{name}}”?', { name: shownTarget?.job.name ?? '' })}
          </DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">
            {shownTarget
              ? t(
                  'auto.components.automations.AutomationsPage.deleteExternalAutomationDescription',
                  'From {{provider}} on {{host}} · {{schedule}}',
                  {
                    provider: getExternalProviderLabel(shownTarget.manager),
                    host: shownTarget.manager.targetLabel,
                    schedule: getExternalAutomationScheduleDisplay(
                      shownTarget.manager,
                      shownTarget.job,
                      t,
                      intlLocale
                    ).label
                  }
                )
              : null}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={onCancel}>
            {t('auto.components.automations.AutomationsPage.73f630b49d', 'Cancel')}
          </Button>
          <Button ref={confirmButtonRef} variant="destructive" size="sm" onClick={onConfirm}>
            {t('auto.components.automations.AutomationsPage.15e0bfb13b', 'Delete')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
