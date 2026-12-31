// Delete bot…, from the sidebar row's menu and from the bot's settings: the same confirm and the same delete.
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { deleteFolderWorkspaceUnlessUnsaved } from '@/components/sidebar/workspace-actions/deletion/folder-workspace-delete'
import { useTranslate } from '@/i18n/use-translate'
import { translate } from '@/i18n/i18n'
import { deleteBot, readBotDeletePlan } from '@/lib/bot-catalog'
import { useAppStore } from '@/store'
import { selectFolderWorkspaceOnHost } from '@/store/workspaces/catalog/folder-workspace-record-index'
import type { Bot } from '../../../../../shared/bot-types'
import { botDeleteCopyKept, botDeleteSentences } from '#shared/bots/deletion/bot-delete-copy'
import type { BotDeletePlan } from '#shared/bots/deletion/bot-delete-plan'
import { botAgentLabel, botErrorMessage, botFolderDisplay } from './bot-presentation'

/** Deletes one already-confirmed bot as `plan` told the person, and cleans up its home folder workspace. */
export async function deleteConfirmedBot(bot: Bot, plan: BotDeletePlan | null): Promise<boolean> {
  const remove = async () => {
    const { copiesLeft = [] } = await deleteBot(bot, plan ? { everything: true } : {})
    const untold = copiesLeft.filter((agent) => !plan?.agentsKeepingCopies.includes(agent))
    if (untold.length > 0) {
      toast.warning(
        `${bot.name}: ${botDeleteCopyKept(translate, untold.map(botAgentLabel).join(', '))}`
      )
    }
  }
  const home = selectFolderWorkspaceOnHost(
    useAppStore.getState(),
    bot.folderWorkspaceId,
    bot.hostId
  )
  try {
    if (!home) {
      // No home record here (its folder workspace isn't loaded): the bot alone is removed.
      await remove()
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
          remove().then(
            () => true,
            (error: unknown) => {
              removeError = error
              throw error
            }
          )
      }
    )
    if (deleted === false) {
      toast.error(botErrorMessage(removeError))
    }
    return deleted === true
  } catch (error) {
    toast.error(botErrorMessage(error))
    return false
  }
}

/** The plan the person is asked about; a host that can't answer says why, and nothing is asked. */
export async function readDeletePlanOrToast(
  bot: Bot
): Promise<{ plan: BotDeletePlan | null } | null> {
  try {
    return { plan: await readBotDeletePlan(bot) }
  } catch (error) {
    toast.error(botErrorMessage(error))
    return null
  }
}

/** Asks, then deletes; resolves true once the bot is gone. */
export function useDeleteBot(bot: Bot): () => Promise<boolean> {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  return async () => {
    const read = await readDeletePlanOrToast(bot)
    if (!read) {
      return false
    }
    const { plan } = read
    const home = selectFolderWorkspaceOnHost(
      useAppStore.getState(),
      bot.folderWorkspaceId,
      bot.hostId
    )
    const confirmed = await confirm({
      title: t('bots.row.deleteTitle', 'Delete {{name}}?', { name: bot.name }),
      description: plan
        ? botDeleteSentences(t, plan, botAgentLabel)
        : t(
            'bots.row.deleteDescription',
            'Its folder stays at {{path}}, with its soul and memory.',
            { path: home?.folderPath ?? botFolderDisplay(bot.folder) }
          ),
      confirmLabel: t('bots.row.deleteConfirm', 'Delete bot'),
      confirmVariant: 'destructive'
    })
    return confirmed && deleteConfirmedBot(bot, plan)
  }
}
