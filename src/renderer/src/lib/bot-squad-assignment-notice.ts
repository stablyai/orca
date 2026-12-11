import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { BOT_SQUAD_MAX_MEMBERS } from '../../../shared/bots/bot-squads'

export type BotSquadAssignmentSkipReason = 'squad_not_found' | 'squad_full' | 'ui_unavailable'

/** Fields `bots.create` returns when a requested Squad placement is skipped. */
export type SquadNotice = {
  squadAssignmentSkipped?: BotSquadAssignmentSkipReason
  squadName?: string
}

/** Shows a localized warning when a newly created bot could not be placed in its requested Squad. */
export function notifyBotSquadAssignmentSkipped(
  reason: BotSquadAssignmentSkipReason,
  squadName?: string
): void {
  if (reason === 'squad_not_found') {
    toast.warning(
      translate(
        'bots.squads.createSkippedNotFound',
        'Created bot at top level because the selected squad no longer exists.'
      )
    )
    return
  }
  if (reason === 'squad_full') {
    toast.warning(
      squadName
        ? translate(
            'bots.squads.createSkippedFullNamed',
            'Created bot at top level because “{{squadName}}” already has the maximum of {{maxMembers}} bots.',
            { squadName, maxMembers: BOT_SQUAD_MAX_MEMBERS }
          )
        : translate(
            'bots.squads.createSkippedFull',
            'Created bot at top level because the selected squad already has the maximum of {{maxMembers}} bots.',
            { maxMembers: BOT_SQUAD_MAX_MEMBERS }
          )
    )
    return
  }
  toast.warning(
    translate(
      'bots.squads.createSkippedUnavailable',
      'Created bot at top level because squad state is currently unavailable.'
    )
  )
}
