import { translate } from '@/i18n/i18n'
import type { SessionOptionSelectChoice } from '#shared/native-chat/input/native-chat-session-options'
import {
  nativeChatSessionChoiceLabel,
  sayNativeChatSessionOptionEnglish,
  type NativeChatSessionOptionCopyId,
  type NativeChatSessionOptionSay
} from '#shared/native-chat/input/session-options/native-chat-session-option-labels'

// Literal English defaults: the localization gate only reads string literals at the call site.

const PIECES: Record<NativeChatSessionOptionCopyId, (values?: { value0: string }) => string> = {
  model: () => translate('components.native-chat.composer.model', 'Model'),
  effort: () => translate('components.native-chat.composer.effort', 'Effort'),
  fastMode: () => translate('components.native-chat.composer.fastMode', 'Fast mode'),
  speed: () => translate('components.native-chat.composer.speed', 'Speed'),
  cyberAccessProgram: () =>
    translate('components.native-chat.composer.cyberAccessProgram', 'Daybreak'),
  daybreakBlue: () =>
    translate('components.native-chat.composer.optionValue.daybreakBlue', 'Daybreak Blue'),
  daybreakRed: () =>
    translate('components.native-chat.composer.optionValue.daybreakRed', 'Daybreak Red'),
  daybreakBlueShort: () =>
    translate('components.native-chat.composer.optionValueShort.daybreakBlue', 'Blue'),
  daybreakRedShort: () =>
    translate('components.native-chat.composer.optionValueShort.daybreakRed', 'Red'),
  thinking: () => translate('components.native-chat.composer.thinking', 'Thinking'),
  standard: () => translate('components.native-chat.composer.optionValue.standard', 'Standard'),
  none: () => translate('components.native-chat.composer.optionValue.none', 'None'),
  off: () => translate('components.native-chat.composer.optionValue.off', 'Off'),
  minimal: () => translate('components.native-chat.composer.optionValue.minimal', 'Minimal'),
  low: () => translate('components.native-chat.composer.optionValue.low', 'Low'),
  medium: () => translate('components.native-chat.composer.optionValue.medium', 'Medium'),
  high: () => translate('components.native-chat.composer.optionValue.high', 'High'),
  xhigh: () => translate('components.native-chat.composer.optionValue.xhigh', 'Extra high'),
  max: () => translate('components.native-chat.composer.optionValue.max', 'Max'),
  ultra: () => translate('components.native-chat.composer.optionValue.ultra', 'Ultra'),
  ultracode: () => translate('components.native-chat.composer.optionValue.ultracode', 'Ultracode'),
  persistent: () =>
    translate('components.native-chat.composer.optionValue.persistent', 'Persistent'),
  minimalShort: () => translate('components.native-chat.composer.optionValueShort.minimal', 'Min'),
  mediumShort: () => translate('components.native-chat.composer.optionValueShort.medium', 'Med'),
  xhighShort: () => translate('components.native-chat.composer.optionValueShort.xhigh', 'XHigh'),
  fast: () => translate('components.native-chat.composer.optionValue.fast', 'Fast'),
  noEffortLevels: () =>
    translate('components.native-chat.composer.noEffortLevels', 'No effort levels'),
  notSet: () => translate('components.native-chat.composer.notSet', 'Not set'),
  toggleOption: (values) =>
    translate('components.native-chat.composer.toggleOption', 'Toggle {{value0}}', values),
  chooseInAgentPicker: () =>
    translate('components.native-chat.composer.chooseInAgentPicker', 'Choose in agent picker…'),
  setWhenSessionStarts: () =>
    translate(
      'components.native-chat.composer.setWhenSessionStarts',
      'Set when the session starts.'
    ),
  availableAfterSessionStarts: () =>
    translate(
      'components.native-chat.composer.availableAfterSessionStarts',
      'Available after the session starts.'
    ),
  modelsLoading: () =>
    translate('components.native-chat.composer.modelsLoading', 'Loading models…'),
  signInForModels: () =>
    translate(
      'components.native-chat.composer.signInForModels',
      'Sign in to see the models you can use.'
    ),
  sessionOptions: () =>
    translate('components.native-chat.composer.sessionOptions', 'Session options')
}

export const sayNativeChatSessionOptionTranslated: NativeChatSessionOptionSay = (id, values) =>
  PIECES[id](values)

/** The start page's wording: Claude runs Ultracode at xhigh, so its pill names both. */
export const sayStartPageSessionOption: NativeChatSessionOptionSay = (id, values) =>
  id === 'ultracode'
    ? `${PIECES.xhighShort()} ${PIECES.ultracode()}`
    : sayNativeChatSessionOptionTranslated(id, values)

export function translatedSessionChoiceLabel(
  choice: SessionOptionSelectChoice,
  optionId: string
): string {
  const sharedEnglish = nativeChatSessionChoiceLabel(
    choice,
    sayNativeChatSessionOptionEnglish,
    optionId
  )
  const translated = nativeChatSessionChoiceLabel(
    choice,
    sayNativeChatSessionOptionTranslated,
    optionId
  )
  // Same string back (English locale or already-literal value): keep the catalog's own label.
  return translated === sharedEnglish ? choice.label : translated
}
