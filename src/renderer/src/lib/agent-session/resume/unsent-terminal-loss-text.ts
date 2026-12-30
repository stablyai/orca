import { translate } from '@/i18n/i18n'
import type { UnsentTerminalLoss } from '#shared/agent-session/view/unsent-terminal-input'

/** The question before unsent terminal input that can't come along is deleted. */
export function discardUnsentTitle(loss: UnsentTerminalLoss): string {
  switch (loss) {
    case 'picture':
      return translate(
        'components.native-chat.unsentTerminal.discardPicture',
        'Discard unsent picture?'
      )
    case 'paste':
      return translate(
        'components.native-chat.unsentTerminal.discardPaste',
        'Discard unsent paste?'
      )
    case 'picture-and-paste':
      return translate(
        'components.native-chat.unsentTerminal.discardPictureAndPaste',
        'Discard unsent picture and paste?'
      )
    case 'text':
      return translate('components.native-chat.unsentTerminal.discardText', 'Discard unsent text?')
  }
}

export function unsentWillBeDiscarded(loss: UnsentTerminalLoss): string {
  switch (loss) {
    case 'picture':
      return translate(
        'components.native-chat.unsentTerminal.pictureDiscarded',
        'The unsent picture will be discarded.'
      )
    case 'paste':
      return translate(
        'components.native-chat.unsentTerminal.pasteDiscarded',
        'The unsent paste will be discarded.'
      )
    case 'picture-and-paste':
      return translate(
        'components.native-chat.unsentTerminal.pictureAndPasteDiscarded',
        'The unsent picture and paste will be discarded.'
      )
    case 'text':
      return translate(
        'components.native-chat.unsentTerminal.textDiscarded',
        'The unsent text will be discarded.'
      )
  }
}
