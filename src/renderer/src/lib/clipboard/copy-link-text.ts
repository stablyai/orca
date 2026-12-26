import { translate } from '@/i18n/i18n'
import { copyClipboardText } from './copy-clipboard-text'

export function copyLinkText(url: string, successMessage?: string): Promise<boolean> {
  return copyClipboardText({
    text: url,
    successMessage,
    failureMessage: translate(
      'auto.components.terminal.pane.TerminalLinkActionPopover.copyLinkFailed',
      'Failed to copy link'
    )
  })
}
