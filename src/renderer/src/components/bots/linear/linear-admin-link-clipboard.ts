import { toast } from 'sonner'
import { describeClipboardWriteFailure } from '@/lib/clipboard/clipboard-write-failure'

export async function copyLinearAdminInstallLink(
  installUrl: string,
  options: {
    onCopied: () => void
    copiedMessage: string
    copyFailedMessage: string
  }
): Promise<boolean> {
  try {
    await window.api.ui.writeClipboardText(installUrl)
    options.onCopied()
    toast.success(options.copiedMessage)
    return true
  } catch (error) {
    toast.error(options.copyFailedMessage, {
      description: describeClipboardWriteFailure(error)
    })
    return false
  }
}
