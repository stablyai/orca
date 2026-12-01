import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import { closeBotGroupRoomTabs } from '@/lib/bot-group-catalog'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { refreshBotHostGroups } from '@/lib/bot-group-list'
import { ownBotHost } from '@/lib/bot-hosts'
import { refreshBotGroupTeams } from '@/lib/bot-team-catalog'
import { deleteBotGroupTeam } from '@/lib/bot-team-rpc'
import type { BotGroupTeam } from '../../../../../shared/bots/bot-group-team-schema'
import { botErrorText } from '../bot-presentation'

export function useBotTeamDelete(): (team: BotGroupTeam) => Promise<boolean> {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  return async (team) => {
    const confirmed = await confirm({
      title: t('bots.teams.removeTitle', 'Remove {{name}}?', { name: team.name }),
      description: t(
        'bots.teams.removeDescription',
        'Its group chats are deleted. Its bots stay in Orca.'
      ),
      confirmLabel: t('bots.teams.removeConfirm', 'Remove team'),
      confirmVariant: 'destructive'
    })
    if (!confirmed) {
      return false
    }
    try {
      const groupIds = new Set(team.groupIds)
      const groups = readBotGroups().filter((group) => groupIds.has(group.id))
      await deleteBotGroupTeam(team.id)
      closeBotGroupRoomTabs(groups)
      await Promise.all([refreshBotGroupTeams(), refreshBotHostGroups(ownBotHost().hostId)])
      toast.success(t('bots.teams.removed', 'Team removed. Its bots were kept.'))
      return true
    } catch (error) {
      toast.error(botErrorText(error))
      return false
    }
  }
}
