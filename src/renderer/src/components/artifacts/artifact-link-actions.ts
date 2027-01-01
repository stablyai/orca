import { translate } from '@/i18n/i18n'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'

export async function copyArtifactLink(
  shareUrl: string,
  options: { showSuccessToast?: boolean } = {}
): Promise<boolean> {
  return copyClipboardText({
    text: shareUrl,
    failureMessage: translate(
      'auto.components.artifacts.copyFailed',
      'Could not copy artifact link'
    ),
    successMessage:
      options.showSuccessToast !== false
        ? translate('auto.components.artifacts.copySuccess', 'Artifact link copied')
        : undefined
  })
}

export function openArtifactInBrowser(shareUrl: string): void {
  openAppHttpLink(shareUrl)
}
