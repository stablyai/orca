import { useLayoutEffect, useRef, useState, type ComponentProps } from 'react'
import { createSharedChunkLoad, type ChunkRequest } from '@/app-shell/startup/shared-chunk-load'
import { currentFocusTarget } from '@/components/languages/focus-return'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import type { NewBotDialog } from './NewBotDialog'
import type { ImportBotDialog } from './ImportBotDialog'
import type { BotGroupMembersDialog } from './BotGroupMembersDialog'
import type { AddConnectorDialog } from './AddConnectorDialog'

const requestNewBot = createSharedChunkLoad(
  () => import('./NewBotDialog').then((module) => ({ default: module.NewBotDialog })),
  'new-bot-dialog'
)
const requestImportBot = createSharedChunkLoad(
  () => import('./ImportBotDialog').then((module) => ({ default: module.ImportBotDialog })),
  'import-bot-dialog'
)
const requestGroupMembers = createSharedChunkLoad(
  () =>
    import('./BotGroupMembersDialog').then((module) => ({ default: module.BotGroupMembersDialog })),
  'bot-group-members-dialog'
)
const requestAddConnector = createSharedChunkLoad(
  () => import('./AddConnectorDialog').then((module) => ({ default: module.AddConnectorDialog })),
  'add-connector-dialog'
)

function botDialogOpener(): HTMLElement | null {
  let target = currentFocusTarget()
  // Menu items disappear on selection. Follow the submenu and menu back to the button.
  for (let depth = 0; depth < 2; depth++) {
    const menu = target?.closest('[role="menu"]')
    if (!menu) {
      break
    }
    const triggerId = menu.getAttribute('aria-labelledby')
    if (!triggerId) {
      const row = document.querySelector<HTMLElement>(
        '[data-slot="context-menu-trigger"][data-state="open"]'
      )
      return row?.querySelector<HTMLElement>('[data-worktree-title-inline-rename]') ?? row
    }
    target = document.getElementById(triggerId)
  }
  return target
}

type DialogLoad<T> = { default: T } | { error: unknown }

function BotDialogLoader<T>({
  request,
  title,
  open = true,
  onOpenChange,
  children
}: {
  request: () => ChunkRequest<T>
  title: string
  open?: boolean
  onOpenChange: (open: boolean) => void
  children: (DialogComponent: T) => React.JSX.Element
}): React.JSX.Element {
  const t = useTranslate()
  const [result, setResult] = useState<DialogLoad<T>>()
  const pending = useRef<ChunkRequest<T> | null>(null)
  const [opener] = useState(botDialogOpener)
  const cancelled = useRef(false)

  useLayoutEffect(() => {
    if (!open) {
      return
    }
    const load = request()
    pending.current = load
    const settle = (value: DialogLoad<T>): void => {
      if (pending.current === load) {
        pending.current = null
        load.release()
        setResult(value)
      }
    }
    void load.loaded.then(settle, (error: unknown) => settle({ error }))
    return () => {
      pending.current = null
      load.release()
    }
  }, [open, request])

  if (result) {
    if ('error' in result) {
      throw result.error
    }
    return children(result.default)
  }

  // Trap Escape immediately, but only show a quiet loading indicator on slow imports.
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          cancelled.current = true
          pending.current?.release()
          pending.current = null
        }
        onOpenChange(next)
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        surface="loading"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (
            cancelled.current &&
            opener?.isConnected &&
            document.activeElement === document.body
          ) {
            opener.focus({ preventScroll: true })
          }
        }}
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <DelayedLoadingStatus label={t('common.loading', 'Loading…')} className="min-h-4" />
      </DialogContent>
    </Dialog>
  )
}

export function LazyNewBotDialog(props: ComponentProps<typeof NewBotDialog>): React.JSX.Element {
  const t = useTranslate()
  return (
    <BotDialogLoader
      request={requestNewBot}
      title={t('bots.new.title', 'New bot')}
      open={props.open}
      onOpenChange={props.onOpenChange}
    >
      {(LoadedDialog) => <LoadedDialog {...props} />}
    </BotDialogLoader>
  )
}

export function LazyImportBotDialog(
  props: ComponentProps<typeof ImportBotDialog>
): React.JSX.Element {
  const t = useTranslate()
  return (
    <BotDialogLoader
      request={requestImportBot}
      title={t('bots.import.title', 'Import from another app')}
      open={props.open}
      onOpenChange={props.onOpenChange}
    >
      {(LoadedDialog) => <LoadedDialog {...props} />}
    </BotDialogLoader>
  )
}

export function LazyBotGroupMembersDialog(
  props: ComponentProps<typeof BotGroupMembersDialog>
): React.JSX.Element {
  const t = useTranslate()
  return (
    <BotDialogLoader
      request={requestGroupMembers}
      title={
        props.group
          ? t('bots.groups.manageMembers', 'Manage members')
          : t('bots.groups.newGroup', 'New group')
      }
      onOpenChange={(open) => !open && props.onClose()}
    >
      {(LoadedDialog) => <LoadedDialog {...props} />}
    </BotDialogLoader>
  )
}

export function LazyAddConnectorDialog(
  props: ComponentProps<typeof AddConnectorDialog>
): React.JSX.Element {
  const t = useTranslate()
  return (
    <BotDialogLoader
      request={requestAddConnector}
      title={t('bots.apps.addAppsTitle', 'Add apps to {{bot}}', { bot: props.bot.name })}
      open={props.open}
      onOpenChange={props.onOpenChange}
    >
      {(LoadedDialog) => <LoadedDialog {...props} />}
    </BotDialogLoader>
  )
}
