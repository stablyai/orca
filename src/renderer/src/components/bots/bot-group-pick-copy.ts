import { translate } from '@/i18n/i18n'
import type { botGroupMissing } from '../../../../shared/bots/bot-group-pick'

export function missingText(missing: ReturnType<typeof botGroupMissing>): string | null {
  return missing === 'pickTwo'
    ? translate('bots.groups.pickTwo', 'Pick 2 or more bots')
    : missing === 'pickOne'
      ? translate('bots.groups.pickOne', 'Pick a bot')
      : missing === 'nameIt'
        ? translate('bots.groups.nameIt', 'Name the group')
        : null
}
