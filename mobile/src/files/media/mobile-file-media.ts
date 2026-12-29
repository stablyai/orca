import { MEDIA_FILE_MIME_TYPES } from '../../../../src/shared/file-preview/media-mime-types'
import { mobileImageMimeType } from '../preview/mobile-artifact-kind'
import type { MobileTerminalArtifactPreviewSource } from '../terminal-artifacts/mobile-terminal-artifact-grant-refresh'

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

export type MobileWorktreeFileMedia = {
  source?: 'worktree'
  worktreeId: string
  relativePath: string
  mimeType: string
}

export type MobileTerminalArtifactFileMedia = {
  source: 'terminalArtifact'
  artifact: MobileTerminalArtifactPreviewSource
  mimeType: string
}

export type MobileFileMedia = MobileWorktreeFileMedia | MobileTerminalArtifactFileMedia

export function mobileFileMedia(
  worktreeId: string,
  relativePath?: string
): MobileWorktreeFileMedia | null {
  const mimeType = relativePath ? mobileFileMediaMime(relativePath) : null
  return relativePath && mimeType ? { worktreeId, relativePath, mimeType } : null
}

export function playableMobileFileMedia(
  worktreeId: string,
  relativePath?: string
): MobileWorktreeFileMedia | null {
  const mimeType = relativePath ? playableMobileFileMediaMime(relativePath) : null
  return relativePath && mimeType ? { worktreeId, relativePath, mimeType } : null
}

/** Terminal artifacts stream audio/video in-page; PDFs and Office docs still use worktree/attachment native viewers. */
export function mobileTerminalArtifactMedia(
  artifact: MobileTerminalArtifactPreviewSource
): MobileTerminalArtifactFileMedia | null {
  const mimeType = playableMobileFileMediaMime(artifact.absolutePath)
  return mimeType ? { source: 'terminalArtifact', artifact, mimeType } : null
}

export function mobileImageFileMedia(
  source:
    | { source: 'worktree'; worktreeId: string; relativePath: string }
    | MobileTerminalArtifactPreviewSource
): MobileFileMedia | null {
  const path = source.source === 'terminalArtifact' ? source.absolutePath : source.relativePath
  const mimeType = mobileImageMimeType(path)
  if (!mimeType) {
    return null
  }
  return source.source === 'terminalArtifact'
    ? { source: 'terminalArtifact', artifact: source, mimeType }
    : { worktreeId: source.worktreeId, relativePath: source.relativePath, mimeType }
}

export function mobileFileMediaPath(media: MobileFileMedia): string {
  return media.source === 'terminalArtifact' ? media.artifact.absolutePath : media.relativePath
}

export function mobileFileMediaIdentityKey(media: MobileFileMedia): string {
  return media.source === 'terminalArtifact'
    ? JSON.stringify([
        'terminalArtifact',
        media.artifact.worktreeId,
        media.artifact.absolutePath,
        media.mimeType
      ])
    : JSON.stringify(['worktree', media.worktreeId, media.relativePath, media.mimeType])
}

// PDFs and Office files count as media because they share the download-then-device-viewer path, opened by the shell instead of a <video>.
const MOBILE_FILE_MEDIA_MIME_TYPES: Record<string, string> = {
  ...MEDIA_FILE_MIME_TYPES,
  '.pdf': PDF_MIME_TYPE,
  ...OFFICE_DOCUMENT_MIME_TYPES
}

export function playableMobileFileMediaMime(path: string): string | null {
  const name = path.split(/[/\\]/).pop() ?? ''
  const dot = name.lastIndexOf('.')
  return dot > 0 ? (MEDIA_FILE_MIME_TYPES[name.slice(dot).toLowerCase()] ?? null) : null
}

export function mobileFileMediaMime(path: string): string | null {
  const name = path.split(/[/\\]/).pop() ?? ''
  const dot = name.lastIndexOf('.')
  return dot > 0 ? (MOBILE_FILE_MEDIA_MIME_TYPES[name.slice(dot).toLowerCase()] ?? null) : null
}
