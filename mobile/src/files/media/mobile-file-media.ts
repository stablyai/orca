import { MEDIA_FILE_MIME_TYPES } from '../../../../src/shared/file-preview/media-mime-types'

export const PDF_MIME_TYPE = 'application/pdf'

// Opened by the phone's own viewer: Quick Look on iOS, an installed Office app on Android.
export const OFFICE_DOCUMENT_MIME_TYPES: Readonly<Record<string, string>> = {
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
}

const OFFICE_DOCUMENT_MIMES = new Set(Object.values(OFFICE_DOCUMENT_MIME_TYPES))

export function isOfficeDocumentMime(mimeType: string): boolean {
  return OFFICE_DOCUMENT_MIMES.has(mimeType)
}

export type MobileFileMedia = {
  worktreeId: string
  relativePath: string
  mimeType: string
}

export function mobileFileMedia(worktreeId: string, relativePath?: string): MobileFileMedia | null {
  const mimeType = relativePath ? mobileFileMediaMime(relativePath) : null
  return relativePath && mimeType ? { worktreeId, relativePath, mimeType } : null
}

// PDFs and Office files count as media because they share the download-then-device-viewer path, opened by the shell instead of a <video>.
const MOBILE_FILE_MEDIA_MIME_TYPES: Record<string, string> = {
  ...MEDIA_FILE_MIME_TYPES,
  '.pdf': PDF_MIME_TYPE,
  ...OFFICE_DOCUMENT_MIME_TYPES
}

export function mobileFileMediaMime(path: string): string | null {
  const name = path.split(/[/\\]/).pop() ?? ''
  const dot = name.lastIndexOf('.')
  return dot > 0 ? (MOBILE_FILE_MEDIA_MIME_TYPES[name.slice(dot).toLowerCase()] ?? null) : null
}
