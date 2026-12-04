import { basename } from '@/lib/path'
import { translate } from '../../../../i18n/i18n'
import { readBrowserAttachmentFile } from '@/lib/files/drop/browser-attachment-files'
import { isAgentConvertibleImagePath } from '../../../../../../shared/native-chat/input/composer/agent-inline-image-types'
import type { NativeChatReservedAttachment } from './native-chat-session-attachment-drop'

/** HEIC/HEIF/TIFF become JPEG copies before any upload or staging; a file that can't converts attaches as is. */
export async function convertNativeChatAgentImages(
  reserved: NativeChatReservedAttachment[],
  forLocalDraft: boolean
): Promise<{ converted: NativeChatReservedAttachment[]; notice: string | null }> {
  const refused = { unsupported: [] as string[], pages: [] as string[], failed: [] as string[] }
  const converted: NativeChatReservedAttachment[] = []
  // One at a time: each conversion is a full-image decode.
  for (const entry of reserved) {
    if (!isAgentConvertibleImagePath(entry.path) || readBrowserAttachmentFile(entry.path)) {
      converted.push(entry)
      continue
    }
    const result = await window.api.fs
      .convertImageForAgent({ filePath: entry.path, forLocalDraft })
      .catch(() => ({ ok: false, reason: 'failed' }) as const)
    if (result.ok) {
      converted.push({ ...entry, path: result.path })
      continue
    }
    refused[result.reason].push(basename(entry.path))
    converted.push(entry)
  }
  const { unsupported, pages, failed } = refused
  const notice = unsupported.length
    ? translate(
        'components.native-chat.composer.imageConversionUnsupported',
        'HEIC photos convert to JPEG only on macOS, so {{files}} attached as a file.',
        { files: unsupported.join(', ') }
      )
    : pages.length
      ? translate(
          'components.native-chat.composer.imageConversionPages',
          '{{files}} has several pages, so it attached as a file instead of one JPEG.',
          { files: pages.join(', ') }
        )
      : failed.length
        ? translate(
            'components.native-chat.composer.imageConversionFailed',
            "Couldn't convert {{files}} to JPEG, so it attached as a file. The image may be damaged.",
            { files: failed.join(', ') }
          )
        : null
  return { converted, notice }
}
