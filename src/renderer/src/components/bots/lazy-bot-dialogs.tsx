import React, { Suspense, type ComponentProps } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import type { NewBotDialog } from './NewBotDialog'
import type { ImportBotDialog } from './ImportBotDialog'
import type { BotGroupMembersDialog } from './BotGroupMembersDialog'
import type { AddConnectorDialog } from './AddConnectorDialog'

const NewBotDialogImpl = lazy(() =>
  import('./NewBotDialog').then((module) => ({ default: module.NewBotDialog }))
)
const ImportBotDialogImpl = lazy(() =>
  import('./ImportBotDialog').then((module) => ({ default: module.ImportBotDialog }))
)
const BotGroupMembersDialogImpl = lazy(() =>
  import('./BotGroupMembersDialog').then((module) => ({ default: module.BotGroupMembersDialog }))
)
const AddConnectorDialogImpl = lazy(() =>
  import('./AddConnectorDialog').then((module) => ({ default: module.AddConnectorDialog }))
)

function BotDialogSuspense({
  title,
  open = true,
  onOpenChange,
  children
}: {
  title: string
  open?: boolean
  onOpenChange: (open: boolean) => void
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Suspense
      fallback={
        <Dialog open={open} onOpenChange={onOpenChange}>
          <DialogContent size="confirm" showCloseButton aria-describedby={undefined}>
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
            </DialogHeader>
            <DelayedLoadingStatus label={t('common.loading', 'Loading…')} className="min-h-4" />
          </DialogContent>
        </Dialog>
      }
    >
      {children}
    </Suspense>
  )
}

export function LazyNewBotDialog(props: ComponentProps<typeof NewBotDialog>): React.JSX.Element {
  const t = useTranslate()
  return (
    <BotDialogSuspense
      title={t('bots.new.title', 'New bot')}
      open={props.open}
      onOpenChange={props.onOpenChange}
    >
      <NewBotDialogImpl {...props} />
    </BotDialogSuspense>
  )
}

export function LazyImportBotDialog(
  props: ComponentProps<typeof ImportBotDialog>
): React.JSX.Element {
  const t = useTranslate()
  return (
    <BotDialogSuspense
      title={t('bots.import.title', 'Import from another app')}
      open={props.open}
      onOpenChange={props.onOpenChange}
    >
      <ImportBotDialogImpl {...props} />
    </BotDialogSuspense>
  )
}

export function LazyBotGroupMembersDialog(
  props: ComponentProps<typeof BotGroupMembersDialog>
): React.JSX.Element {
  const t = useTranslate()
  return (
    <BotDialogSuspense
      title={
        props.group
          ? t('bots.groups.manageMembers', 'Manage members')
          : t('bots.groups.newGroup', 'New group')
      }
      onOpenChange={(open) => !open && props.onClose()}
    >
      <BotGroupMembersDialogImpl {...props} />
    </BotDialogSuspense>
  )
}

export function LazyAddConnectorDialog(
  props: ComponentProps<typeof AddConnectorDialog>
): React.JSX.Element {
  const t = useTranslate()
  return (
    <BotDialogSuspense
      title={t('bots.apps.addAppsTitle', 'Add apps to {{bot}}', { bot: props.bot.name })}
      open={props.open}
      onOpenChange={props.onOpenChange}
    >
      <AddConnectorDialogImpl {...props} />
    </BotDialogSuspense>
  )
}
