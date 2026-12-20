import {
  filePreviewForPath,
  isRasterImagePath
} from '../../../../src/shared/file-preview/file-preview-kind'
import { isChatZipAttachmentPath } from '../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import type { MobileFilePreviewRouteParams } from '../preview/mobile-file-preview-route'
import { MobileChatAttachmentDocumentPreview } from './MobileChatAttachmentDocumentPreview'
import { MobileChatAttachmentFilePreview } from './MobileChatAttachmentFilePreview'
import { MobileChatAttachmentPreview } from './MobileChatAttachmentPreview'
import { MobileChatZipAttachmentPreview } from './MobileChatZipAttachmentPreview'
import { mobileChatAttachmentPreviewKind } from './mobile-chat-attachment-document-read'

export function MobileChatAttachmentRoute({ params }: { params: MobileFilePreviewRouteParams }) {
  const path = params.absolutePath ?? ''
  if (isChatZipAttachmentPath(path)) {
    return <MobileChatZipAttachmentPreview hostId={params.hostId} path={path} />
  }
  const kind = mobileChatAttachmentPreviewKind(path)
  if (kind === 'markdown' || kind === 'html') {
    return <MobileChatAttachmentDocumentPreview params={params} kind={kind} />
  }
  // React Native's Image draws no SVG, so its markup reads as text; an image whose size can't be
  // checked before decoding (AVIF) gets the no-preview state.
  return kind === 'text' ||
    kind === 'csv' ||
    filePreviewForPath(path)?.mimeType === 'image/svg+xml' ? (
    <MobileChatAttachmentPreview params={params} />
  ) : (
    <MobileChatAttachmentFilePreview
      params={params}
      kind={kind === 'image' && !isRasterImagePath(path) ? 'none' : kind}
    />
  )
}
