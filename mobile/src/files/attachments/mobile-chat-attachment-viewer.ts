import {
  filePreviewForPath,
  isRasterImagePath
} from '../../../../src/shared/file-preview/file-preview-kind'
import {
  nativeChatAttachmentPreviewKind,
  type NativeChatAttachmentPreviewKind
} from '../../../../src/shared/native-chat/attachments/native-chat-attachment-preview-kind'
import { isMarkdownPath } from '../explorer/file-tree'
import { classifyMobileArtifact } from '../preview/mobile-artifact-kind'

export type MobileChatAttachmentDocumentFormat = 'markdown' | 'html'

export type MobileChatAttachmentViewer =
  | { view: 'document'; format: MobileChatAttachmentDocumentFormat }
  | { view: 'text' }
  | { view: 'file'; kind: NativeChatAttachmentPreviewKind }

export function mobileChatAttachmentViewer(path: string): MobileChatAttachmentViewer {
  const kind = nativeChatAttachmentPreviewKind(path)
  // Markdown and HTML render with a Preview/Source switch; HTML reuses the sealed workspace-file frame.
  if (kind === 'text' && isMarkdownPath(path)) {
    return { view: 'document', format: 'markdown' }
  }
  if (kind === 'text' && classifyMobileArtifact(path) === 'html') {
    return { view: 'document', format: 'html' }
  }
  // React Native's Image draws no SVG, so its markup reads as text; an image whose size can't be
  // checked before decoding (AVIF) gets the no-preview state.
  if (kind === 'text' || kind === 'csv' || filePreviewForPath(path)?.mimeType === 'image/svg+xml') {
    return { view: 'text' }
  }
  return { view: 'file', kind: kind === 'image' && !isRasterImagePath(path) ? 'none' : kind }
}
