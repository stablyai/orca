import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { copyClipboardText } from './copy-clipboard-text'

export function isCopyOnlyAppLink(href: string): boolean {
  return /^(?:notion|viking):\/\/[^\s]+$/i.test(href)
}

export function copyOnlyAppLinkLabel(t: Translate = translate): string {
  return t('auto.components.terminal.pane.TerminalLinkActionPopover.copyLink', 'Copy link')
}

export function copyAppLink(href: string): Promise<boolean> {
  return copyClipboardText({
    text: href,
    writeText: (text) => window.api.ui.writeTerminalClipboardText(text),
    successMessage: translate(
      'auto.components.terminal.pane.TerminalLinkActionPopover.copiedLink',
      'Copied link'
    ),
    failureMessage: translate(
      'auto.components.terminal.pane.TerminalLinkActionPopover.copyLinkFailed',
      'Failed to copy link'
    )
  })
}
