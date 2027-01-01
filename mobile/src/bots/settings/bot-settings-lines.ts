// The one-line state under a Settings row; Look around and Memory upkeep share the desktop's lines.
import { botMemberSource, type BotMember } from '#shared/bot-types'
import type { BotLookAround } from '#shared/bots/look-around/bot-look-around'
import {
  botLookAroundLine,
  botTidyUpLine,
  type BotSettingsLineWords
} from '#shared/bots/settings/bot-settings-row-lines'
import { formatTidyUpTime, type BotTidyUp } from '#shared/bots/soul-memory/bot-tidy-up'
import {
  CONNECTOR_SOURCE_NAMES,
  CONNECTOR_SOURCES
} from '#shared/connectors/external-conversation-link'
import type { Translate } from '../../i18n/mobile-i18n'
import { lookAroundEveryLabel } from '../look-around/look-around-every-label'

function lineWords(t: Translate, intlLocale: string): BotSettingsLineWords {
  return { t, format: (at, options) => new Intl.DateTimeFormat(intlLocale, options).format(at) }
}

/** "Twice a day, 8 AM and 1 PM · last looked 1:02 PM". */
export function lookAroundLine(
  setting: BotLookAround,
  lastLookedAt: number | undefined,
  t: Translate,
  intlLocale: string
): string {
  return botLookAroundLine(setting, lastLookedAt, {
    ...lineWords(t, intlLocale),
    lookEvery: (every) => lookAroundEveryLabel(every, t)
  })
}

/** "Every day after 3:00 AM · last tidied today". */
export function tidyUpLine(
  setting: BotTidyUp,
  lastTidiedAt: number | undefined,
  t: Translate,
  intlLocale: string
): string {
  const words = lineWords(t, intlLocale)
  return botTidyUpLine(setting, lastTidiedAt, {
    ...words,
    tidyEvery: (current) => {
      const time = formatTidyUpTime(current.at, (date, options) =>
        words.format(date.getTime(), options)
      )
      return current.every === 'night'
        ? t('bots.settings.tidyEveryDayLine', 'Every day after {{time}}', { time })
        : t('bots.settings.tidyEveryWeekLine', 'Every 7 days after {{time}}', { time })
    }
  })
}

/** "Slack 2 people with access · 1 request"; with nobody added, "Only you", or to a teammate
 *  "Only the owner can ask". */
export function whoCanAskLine(
  members: readonly BotMember[],
  requests: number,
  t: Translate,
  teammate: boolean
): string {
  const parts = CONNECTOR_SOURCES.flatMap((source) => {
    const people = members.filter((member) => botMemberSource(member) === source).length
    return people > 0
      ? [
          t('bots.settings.withAccess', '{{service}} {{people}} with access', {
            service: CONNECTOR_SOURCE_NAMES[source],
            people
          })
        ]
      : []
  })
  if (requests > 0) {
    parts.push(
      t('bots.settings.requests', '{{count}} requests', {
        count: requests,
        defaultValue_one: '{{count}} request'
      })
    )
  }
  if (parts.length > 0) {
    return parts.join(' · ')
  }
  return teammate
    ? t('bots.whoCanAsk.ownerOnly', 'Only the owner can ask')
    : t('bots.settings.onlyYou', 'Only you')
}
