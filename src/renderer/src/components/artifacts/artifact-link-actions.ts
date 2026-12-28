import { translate } from '@/i18n/i18n'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { revealInFileManager } from '@/lib/files/os-open/reveal-in-file-manager'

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

export function revealArtifactSource(localSourcePath: string): void {
  void revealInFileManager(localSourcePath, LOCAL_EXECUTION_HOST_ID)
}
