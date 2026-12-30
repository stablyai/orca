import { translate } from '@/i18n/i18n'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store'
import type { BotGroup } from '../../../shared/bots/groups/bot-group'

/** A room whose home can't open; a blocked path has already shown its own notice. */
export class BotGroupRoomUnavailableError extends Error {
  constructor(
    message: string,
    readonly userNotified: boolean
  ) {
    super(message)
  }
}

export function homeUnavailable(
  group: BotGroup,
  userNotified: boolean
): BotGroupRoomUnavailableError {
  return new BotGroupRoomUnavailableError(
    translate(
      'bots.groups.homeUnavailable',
      'The home workspace for “{{name}}” on {{host}} is unavailable.',
      {
        name: group.name,
        host: selectExecutionHostDisplayLabel(useAppStore.getState(), group.hostId)
      }
    ),
    userNotified
  )
}

/** Main or a window said no; the home itself is fine. */
export function roomNotOpened(): BotGroupRoomUnavailableError {
  return new BotGroupRoomUnavailableError(
    translate('bots.errors.generic', 'Something went wrong. Try again.'),
    false
  )
}
