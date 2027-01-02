// Delete bot…, from the sidebar row's menu and from the bot's settings: the same confirm and the same delete.
import { createElement, Fragment } from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { deleteFolderWorkspaceUnlessUnsaved } from '@/components/sidebar/workspace-actions/deletion/folder-workspace-delete'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { deleteBot, readBotDeletePlan } from '@/lib/bot-catalog'
import { useAppStore } from '@/store'
import { selectFolderWorkspaceOnHost } from '@/store/workspaces/catalog/folder-workspace-record-index'
import type { Bot } from '../../../../../shared/bot-types'
import { botDeleteText, botOnlyDeleteText } from '#shared/bots/deletion/bot-delete-copy'
import type { BotDeleted, BotDeletePlan } from '#shared/bots/deletion/bot-delete-plan'
import { UNSAVED_DRAFTS_REMOVAL_REFUSAL } from '#shared/worktree/removal/removal'
import { botAgentNames, botErrorMessage, botFailureOf } from './bot-presentation'
import { botDeleteComputerLine } from './BotDeleteComputer'

/** A bot with what its Delete question says; a null plan is a host that only knows how to keep the
 *  folder and chats. */
export type BotToDelete = { bot: Bot; plan: BotDeletePlan | null; again?: boolean }

const homeOf = (bot: Bot) =>
  selectFolderWorkspaceOnHost(useAppStore.getState(), bot.folderWorkspaceId, bot.hostId)

const failed = (bot: Bot, error: unknown) => toast.error(`${bot.name}: ${botErrorMessage(error)}`)

/** Whether the host said that the bot is still whole. A lost answer or a half-done delete doesn't. */
const surelyKept = (error: unknown): boolean =>
  error instanceof Error &&
  (error.message === UNSAVED_DRAFTS_REMOVAL_REFUSAL ||
    ![undefined, 'deleteUnfinished'].includes(botFailureOf(error)?.code))

/** Deletes one bot as confirmed, and cleans up its home folder workspace. `unclear`: it may be gone. */
export async function deleteConfirmedBot({
  bot,
  plan
}: BotToDelete): Promise<BotDeleted & { unclear?: boolean }> {
  let answer: BotDeleted = { deleted: false }
  const remove = async () => {
    answer = await deleteBot(bot, plan ? { confirmed: plan } : {})
    if (answer.deleted && answer.googleSetupCleanupUnconfirmed) {
      toast.warning(
        translate(
          'bots.google.cleanupUnconfirmed',
          'Bot deleted. Some Google setup details may still be saved on the host.'
        )
      )
    }
    return !answer.changed
  }
  const home = homeOf(bot)
  try {
    if (!home) {
      // No home record here (its folder workspace isn't loaded): the bot alone is removed.
      await remove()
      return answer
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
          remove().catch((error: unknown) => {
            removeError = error
            throw error
          })
      }
    )
    if (deleted === false && !answer.changed) {
      failed(bot, removeError)
      return { deleted: false, unclear: !surelyKept(removeError) }
    }
    return { ...answer, deleted: deleted === true }
  } catch (error) {
    failed(bot, error)
    return { deleted: false, unclear: !surelyKept(error) }
  }
}

/** The plan the person is asked about; a host that can't answer says why, and nothing is asked. */
export async function readBotToDelete(bot: Bot): Promise<BotToDelete | null> {
  try {
    return { bot, plan: await readBotDeletePlan(bot) }
  } catch (error) {
    failed(bot, error)
    return null
  }
}

export function deleteQuestionText(
  t: ReturnType<typeof useTranslate>,
  { bot, plan, again }: BotToDelete
): string {
  return plan
    ? botDeleteText(t, bot.name, plan, (names) => botAgentNames(names, bot.hostId), again)
    : botOnlyDeleteText(t, bot.name)
}

/** Bots being asked about or deleted, so a second click asks nothing. */
const underWay = new Set<string>()

async function askAndDelete(
  bot: Bot,
  t: ReturnType<typeof useTranslate>,
  confirm: ReturnType<typeof useConfirmationDialog>,
  stillShown?: () => boolean
): Promise<boolean> {
  let asked = await readBotToDelete(bot)
  while (asked && stillShown?.() !== false) {
    const confirmed = await confirm({
      title: t('bots.row.deleteTitle', 'Delete {{name}}?', { name: bot.name }),
      description: createElement(
        Fragment,
        null,
        botDeleteComputerLine([bot], 'pb-2'),
        deleteQuestionText(t, asked)
      ),
      confirmLabel: t('bots.row.deleteConfirm', 'Delete bot'),
      confirmVariant: 'destructive',
      ignoresOpeningGesture: 'buttons'
    })
    if (!confirmed) {
      return false
    }
    const { deleted, changed } = await deleteConfirmedBot(asked)
    if (!changed) {
      return deleted
    }
    asked = { bot, plan: changed, again: true }
  }
  return false
}

/** Asks, then deletes; resolves true once the bot is gone. `stillShown`: false drops a late question. */
export function useDeleteBot(bot: Bot, stillShown?: () => boolean): () => Promise<boolean> {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  return async () => {
    const key = `${bot.hostId}:${bot.id}`
    if (underWay.has(key)) {
      return false
    }
    underWay.add(key)
    return askAndDelete(bot, t, confirm, stillShown).finally(() => underWay.delete(key))
  }
}
