import { translate } from '@/i18n/i18n'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'

export async function copyRichMarkdownLink(
  href: string,
  onCopied: (message: string) => void
): Promise<void> {
  const copied = await copyClipboardText({
    text: href,
    failureMessage: translate(
      'auto.components.editor.richMarkdownLinkClipboard.copyLinkFailed',
      'Failed to copy link'
    )
  })
  if (copied) {
    onCopied(
      translate('auto.components.editor.richMarkdownLinkClipboard.copiedLink', 'Copied link')
    )
  }
}
