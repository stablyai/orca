import { translate } from '@/i18n/i18n'
import { toast } from 'sonner'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { openBotGroup } from '@/lib/bot-group-catalog'
import { botErrorText } from './bot-presentation'

export type CreatedSubgroupPlacement = {
  parentName: string
  onCreated: (group: BotGroup) => Promise<void>
}

/** Opens a group just made. It exists now, so a failed open is a toast with Retry. */
export function openCreatedBotGroup(group: BotGroup): void {
  void openBotGroup(group).catch((error: unknown) =>
    toast.error(
      translate('bots.groups.createdNotOpened', 'Created “{{name}}”, but couldn’t open it.', {
        name: group.name
      }),
      {
        id: `bot-group-open:${group.id}`,
        description: botErrorText(error),
        duration: 10000,
        action: {
          label: translate('bots.groups.retryOpen', 'Retry'),
          onClick: () => openCreatedBotGroup(group)
        }
      }
    )
  )
}

/** Places a group just made. It exists now, so a failed placement is a toast with Retry. */
export async function placeCreatedSubgroup(
  group: BotGroup,
  subgroup: CreatedSubgroupPlacement
): Promise<void> {
  try {
    await subgroup.onCreated(group)
  } catch (error) {
    toast.error(
      translate(
        'bots.groups.createdNotPlaced',
        'Created “{{name}}”. Couldn’t place it under “{{parent}}”.',
        { name: group.name, parent: subgroup.parentName }
      ),
      {
        id: `bot-group-place:${group.id}`,
        description: botErrorText(error),
        duration: 10000,
        action: {
          label: translate('bots.groups.retryOpen', 'Retry'),
          onClick: () => void placeCreatedSubgroup(group, subgroup)
        }
      }
    )
  }
}
