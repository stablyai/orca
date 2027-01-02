import { createElement } from 'react'
import { toast } from 'sonner'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import {
  botGroupDeletionCandidates,
  botGroupMemberBots
} from '#shared/bots/groups/bot-group-roster'
import { useTranslate } from '@/i18n/use-translate'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { readBots, readBotHostListed, readBotHostState } from '@/lib/bot-catalog-snapshot'
import {
  readBotGroups,
  readBotGroupHostListed,
  stampBotGroupHost
} from '@/lib/bot-group-catalog-snapshot'
import { deleteBotGroup } from '@/lib/bot-group-catalog'
import { refreshBotHostGroups } from '@/lib/bot-group-list'
import { callBotRpc } from '@/lib/bot-hosts'
import { sharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { botErrorText } from '../core/bot-presentation'
import { deleteConfirmedBot } from '../core/use-delete-bot'
import { BotGroupDeleteMembers } from './BotGroupDeleteMembers'

function canDeleteMembers(group: BotGroup): boolean {
  return (
    readBotHostState(group.hostId) === 'live' &&
    readBotHostListed(group.hostId) &&
    readBotGroupHostListed(group.hostId) &&
    !sharedBotHostOf(group.hostId)
  )
}

// The list shown when the dialog opened may no longer describe the group or its other memberships.
async function stillEligible(
  group: BotGroup,
  selected: readonly Bot[],
  beforeDelete: boolean
): Promise<boolean> {
  const { groups } = await callBotRpc(group, 'bots.groups.list')
  const current = groups.find(({ id }) => id === group.id)
  if (
    !canDeleteMembers(group) ||
    (beforeDelete
      ? current?.revision !== group.revision ||
        current.folderWorkspaceId !== group.folderWorkspaceId
      : current !== undefined)
  ) {
    return false
  }
  const roster = current ? stampBotGroupHost(group.hostId, current) : group
  const eligible = botGroupDeletionCandidates(roster, readBots(), [
    ...groups.map((other) => stampBotGroupHost(group.hostId, other)),
    ...readBotGroups().filter((other) => other.hostId !== group.hostId)
  ])
  return selected.every((bot) =>
    eligible.some(
      (candidate) =>
        candidate.id === bot.id &&
        candidate.createdAt === bot.createdAt &&
        candidate.folderWorkspaceId === bot.folderWorkspaceId &&
        candidate.name === bot.name
    )
  )
}

/** Confirms, then deletes; true once the group is gone. */
export function useBotGroupDelete(): (group: BotGroup) => Promise<boolean> {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  return async (group) => {
    const bots = readBots()
    const eligible = canDeleteMembers(group)
      ? botGroupDeletionCandidates(group, bots, readBotGroups())
      : []
    let selected: readonly Bot[] = []
    const confirmed = await confirm({
      title: t('bots.groups.deleteTitle', 'Delete {{name}}?', { name: group.name }),
      description: eligible.length
        ? t(
            'bots.groups.deleteChoice',
            'This deletes the group and all its topics. Unchecked bots stay.'
          )
        : t('bots.groups.deleteDescription', 'Its bots are not deleted.'),
      details: eligible.length
        ? createElement(BotGroupDeleteMembers, {
            key: createNonSecureContextUuid(),
            members: botGroupMemberBots(group, bots),
            eligible,
            onChange: (next) => {
              selected = next
            }
          })
        : undefined,
      confirmLabel: eligible.length
        ? t('common.delete', 'Delete')
        : t('bots.groups.deleteConfirm', 'Delete group'),
      confirmVariant: 'destructive',
      ignoresOpeningGesture: true
    })
    if (!confirmed) {
      return false
    }
    try {
      if (selected.length && !(await stillEligible(group, selected, true))) {
        toast.error(
          t('bots.failures.groupChanged', 'The group changed. Reopen this dialog and try again.')
        )
        return false
      }
      await deleteBotGroup(group)
    } catch (error) {
      toast.error(botErrorText(error))
      return false
    }
    function warnKept(names: string[]): void {
      toast.warning(
        t('bots.groups.deleteIncomplete', 'Group deleted. Could not delete {{names}}.', {
          names: names.join(', ')
        })
      )
    }
    try {
      await refreshBotHostGroups(group.hostId)
    } catch {
      // The group is gone. Keep the selected bots when membership cannot be verified.
      if (selected.length) {
        warnKept(selected.map((bot) => bot.name))
      } else {
        toast.warning(
          t('bots.groups.deleteRefreshFailed', 'Group deleted. Could not refresh the group list.')
        )
      }
      return true
    }
    const kept: string[] = []
    for (const bot of selected) {
      try {
        if (!(await stillEligible(group, [bot], false)) || !(await deleteConfirmedBot(bot))) {
          kept.push(bot.name)
        }
      } catch {
        kept.push(bot.name)
      }
    }
    if (kept.length) {
      warnKept(kept)
    }
    return true
  }
}
