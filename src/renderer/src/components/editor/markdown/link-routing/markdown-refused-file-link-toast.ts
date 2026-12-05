import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { isMarkdownLineLinkWithoutFileName } from './markdown-internal-links'

/** Explains a file link the resolver refused because its :line suffix names no file (e.g. a bare `:30`). */
export function showRefusedMarkdownFileLinkToast(href: string, sourceFilePath: string): void {
  if (!isMarkdownLineLinkWithoutFileName(href, sourceFilePath)) {
    return
  }
  toast.error(
    translate('auto.components.editor.MarkdownPreview.6c043947ae', 'File not found: {{value0}}', {
      value0: href
    })
  )
}
