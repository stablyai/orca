// A failed Who can ask save, kept as data and worded at render, so a language change or a Try again
// rewords it instead of showing the language it failed in.
import type { Translate } from '@/i18n/use-translate'
import type { BotMember } from '../../../../shared/bot-types'
import type { BotMembersFull } from '../../../../shared/bots/bot-member-capacity'
import { botPersonName } from './bot-person-suffixes'

/** Why a save failed, kept as data so its message is worded in the language shown now. */
export type SaveFailure =
  | { kind: 'full'; full: BotMembersFull }
  | { kind: 'add'; people: readonly BotMember[] }
  | { kind: 'remove' }

/** The failed save's message, worded at render, so a language change or a Try again rewords it. */
export function saveFailureMessage(failure: SaveFailure, t: Translate): string {
  switch (failure.kind) {
    // An add past a limit saves nobody; say who and which limit.
    case 'full': {
      // Each refused person in the language shown now; an older host sends only labelled names.
      const { people, names: legacyNames, limit } = failure.full
      const names = people ? people.map((person) => botPersonName(t, person)) : legacyNames
      const values = { names: names.join(', '), count: limit }
      return failure.full.scope === 'bot'
        ? t(
            'bots.whoCanAsk.fullBot',
            'Nobody was added: {{names}} would go past the {{count}} people a bot can have.',
            values
          )
        : t(
            'bots.whoCanAsk.fullWorkspace',
            'Nobody was added: {{names}} would go past the {{count}} people this workspace can have.',
            values
          )
    }
    case 'add':
      return t('bots.whoCanAsk.addFailed', 'Couldn’t add {{names}}.', {
        names: failure.people.map((member) => botPersonName(t, member)).join(', ')
      })
    case 'remove':
      return t('bots.whoCanAsk.removeFailed', 'Couldn’t remove the people you added.')
  }
}
