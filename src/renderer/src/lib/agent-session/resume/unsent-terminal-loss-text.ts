import { translate } from '@/i18n/i18n'
import type { UnsentTerminalLoss } from '#shared/agent-session/view/unsent-terminal-input'

const TITLES: Record<UnsentTerminalLoss, () => string> = {
  picture: () =>
    translate('components.native-chat.unsentTerminal.discardPicture', 'Discard unsent picture?'),
  paste: () =>
    translate('components.native-chat.unsentTerminal.discardPaste', 'Discard unsent paste?'),
  'picture-and-paste': () =>
    translate(
      'components.native-chat.unsentTerminal.discardPictureAndPaste',
      'Discard unsent picture and paste?'
    ),
  text: () => translate('components.native-chat.unsentTerminal.discardText', 'Discard unsent text?')
}

const DESCRIPTIONS: Record<UnsentTerminalLoss, () => string> = {
  picture: () =>
    translate(
      'components.native-chat.unsentTerminal.pictureDiscarded',
      'The unsent picture will be discarded.'
    ),
  paste: () =>
    translate(
      'components.native-chat.unsentTerminal.pasteDiscarded',
      'The unsent paste will be discarded.'
    ),
  'picture-and-paste': () =>
    translate(
      'components.native-chat.unsentTerminal.pictureAndPasteDiscarded',
      'The unsent picture and paste will be discarded.'
    ),
  text: () =>
    translate(
      'components.native-chat.unsentTerminal.textDiscarded',
      'The unsent text will be discarded.'
    )
}

export const discardUnsentTitle = (loss: UnsentTerminalLoss): string => TITLES[loss]()
export const unsentWillBeDiscarded = (loss: UnsentTerminalLoss): string => DESCRIPTIONS[loss]()
