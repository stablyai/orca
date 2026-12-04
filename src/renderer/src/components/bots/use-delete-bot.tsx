// Delete bot…, from the sidebar row's menu and from the bot's settings: the same confirm and the same delete.
import { useState } from 'react'
import { toast } from 'sonner'
import { Checkbox } from '@/components/ui/checkbox'
import { DialogDescription } from '@/components/ui/dialog'
import { DialogWarning } from '@/components/ui/dialog-parts'
import { Label } from '@/components/ui/label'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { deleteFolderWorkspaceUnlessUnsaved } from '@/components/sidebar/workspace-actions/deletion/folder-workspace-delete'
import { useTranslate } from '@/i18n/use-translate'
import { deleteBot } from '@/lib/bot-catalog'
import { useAppStore } from '@/store'
import { selectFolderWorkspaceOnHost } from '@/store/folder-workspaces/folder-workspace-record-index'
import type { Bot } from '../../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { botErrorMessage, botFolderDisplay } from './bot-presentation'
import { botHostLabelOf } from './use-bot-host-label'

// Keys each confirm's option, so a tick never carries over to the next prompt the surface shows.
let deleteFolderPromptId = 0

/** What happens to the folder, as the tick says; unticked by default. `host` names a paired server's. */
function DeleteFolderChoice({
  path,
  host,
  onChange
}: {
  path: string
  host: string | null
  onChange: (deleteFolder: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [checked, setChecked] = useState(false)
  const place = { path, host }
  const description = checked
    ? host
      ? t(
          'bots.row.deleteDescriptionWithFolderOnHost',
          'Its folder at {{path}} on {{host}} is deleted too, with its soul, memory and skills.',
          place
        )
      : t(
          'bots.row.deleteDescriptionWithFolder',
          'Its folder at {{path}} is deleted too, with its soul, memory and skills.',
          place
        )
    : host
      ? t(
          'bots.row.deleteDescriptionOnHost',
          'Its folder stays at {{path}} on {{host}}, with its soul and memory.',
          place
        )
      : t(
          'bots.row.deleteDescription',
          'Its folder stays at {{path}}, with its soul and memory.',
          place
        )
  return (
    <>
      <DialogDescription>{description}</DialogDescription>
      <div className="flex flex-col gap-1.5">
        <div className="flex items-start gap-2">
          <Checkbox
            id="bot-delete-folder"
            className="mt-0.5"
            checked={checked}
            onCheckedChange={(next) => {
              setChecked(next === true)
              onChange(next === true)
            }}
          />
          <Label htmlFor="bot-delete-folder" variant="dialog">
            {t('bots.row.deleteFolder', 'Also delete its folder')}
          </Label>
        </div>
        {checked ? (
          <DialogWarning className="ml-6">
            {t('bots.row.deleteFolderWarning', "This can't be undone.")}
          </DialogWarning>
        ) : null}
      </div>
    </>
  )
}

/** Asks, then deletes; resolves true once the bot is gone. The folder stays on disk unless the owner ticks it. */
export function useDeleteBot(bot: Bot): () => Promise<boolean> {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  return async () => {
    const state = useAppStore.getState()
    const home = selectFolderWorkspaceOnHost(state, bot.folderWorkspaceId, bot.hostId)
    const host = botHostLabelOf(state, bot.hostId)
    // Unloaded, a paired server's folder is shown as its home-relative path, not in this computer's separators.
    const path =
      home?.folderPath ??
      botFolderDisplay(bot.folder, bot.hostId === LOCAL_EXECUTION_HOST_ID ? undefined : false)
    let deleteFolder = false
    deleteFolderPromptId += 1
    const confirmed = await confirm({
      title: t('bots.row.deleteTitle', 'Delete {{name}}?', { name: bot.name }),
      // The description sits in details, so it changes with the tick.
      details: (
        <DeleteFolderChoice
          key={deleteFolderPromptId}
          path={path}
          host={host}
          onChange={(next) => {
            deleteFolder = next
          }}
        />
      ),
      confirmLabel: t('bots.row.deleteConfirm', 'Delete bot'),
      confirmVariant: 'destructive'
    })
    if (!confirmed) {
      return false
    }
    const params = deleteFolder ? { deleteFolder: true } : {}
    // The host drops the bot's record last, so a refused or failed folder removal leaves the bot listed.
    const failureMessage = (error: unknown): string => {
      if (!deleteFolder) {
        return botErrorMessage(error)
      }
      if (error instanceof Error && error.message === 'bot_folder_not_owned') {
        return host
          ? t(
              'bots.row.deleteFolderNotOwnedOnHost',
              "{{path}} on {{host}} belongs to another bot, so {{name}} wasn't deleted. Delete it without its folder.",
              { path, host, name: bot.name }
            )
          : t(
              'bots.row.deleteFolderNotOwned',
              "{{path}} belongs to another bot, so {{name}} wasn't deleted. Delete it without its folder.",
              { path, name: bot.name }
            )
      }
      return botErrorMessage(
        error,
        t(
          'bots.row.deleteFolderFailed',
          "Couldn't delete {{name}} with its folder, so it's still here. Try again, or delete it without its folder.",
          { name: bot.name }
        )
      )
    }
    try {
      if (!home) {
        // No home record here (its folder workspace isn't loaded): the bot alone is removed.
        await deleteBot(bot, params)
        return true
      }
      // The folder-workspace path guards unsaved files and clears the home's tabs; the bot owns the removal.
      // It reports a failed removal only as false, so the host's refusal is kept for the toast.
      let removeError: unknown
      const deleted = await deleteFolderWorkspaceUnlessUnsaved(
        useAppStore.getState,
        home.id,
        bot.hostId,
        {
          remove: () =>
            deleteBot(bot, params).then(
              () => true,
              (error: unknown) => {
                removeError = error
                throw error
              }
            )
        }
      )
      if (deleted === false) {
        toast.error(failureMessage(removeError))
      }
      return deleted === true
    } catch (error) {
      toast.error(failureMessage(error))
      return false
    }
  }
}
