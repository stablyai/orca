import type { MobileFileMedia } from '../media/mobile-file-media'
import { classifyMobileArtifact } from './mobile-artifact-kind'
import { translate, type Translate } from '../../i18n/mobile-i18n'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import type { SupportedUiLocale } from '../../../../src/shared/i18n/ui-locale'
import { parseFileWriteResult } from '../../../../src/shared/file-write/file-write-disk-precondition'
import type { RpcFailure } from '../../transport/rpc/rpc-wire-types'
import { isMarkdownPath } from '../explorer/file-tree'
import { isTerminalArtifactGrantError } from '../terminal-artifacts/terminal-artifact-grant-error'

export type MobileFilePreviewTextKind = 'html' | 'markdown' | 'svg' | 'text'

export type MobileFilePreviewResult =
  | { status: 'ready'; kind: 'media'; media: MobileFileMedia }
  | {
      status: 'loading'
      message: string
    }
  | {
      status: 'waiting'
      message: string
      reconnect: true
    }
  | {
      status: 'ready'
      kind: 'image'
      dataUri: string
    }
  | {
      status: 'ready'
      kind: MobileFilePreviewTextKind
      content: string
      truncated: boolean
      byteLength: number
      /** Loaded past the single-read cap, so the phone can show it but not edit it. */
      readOnly?: true
      /** Decoded from legacy bytes; no explicit conversion flow exists on the phone. */
      decodedLegacy?: true
    }
  | {
      status: 'empty'
      kind: MobileFilePreviewTextKind
    }
  | {
      status: 'error'
      message: string
      reconnect: boolean
    }

export function normalizeMobileFilePreviewResult(
  relativePath: string,
  result: unknown
): MobileFilePreviewResult {
  if (classifyMobileArtifact(relativePath) === 'image') {
    return normalizeImagePreviewResult(result)
  }
  return normalizeTextPreviewResult(relativePath, result)
}

// Keep the refusal code because it supplies fallback display copy.
export function previewErrorFromRefusal(error: RpcFailure['error']): MobileFilePreviewResult {
  return previewError(error.message || error.code)
}

export function isFileTooLargePreviewRefusal(error: RpcFailure['error']): boolean {
  return `${error.code} ${error.message}`.toLowerCase().includes('file_too_large')
}

export function terminalArtifactPreviewChangedError(): MobileFilePreviewResult {
  return {
    status: 'error',
    message: translate(
      'files.filePreviewResponse.fileChanged',
      'File changed on desktop. Reload preview before saving'
    ),
    reconnect: false
  }
}

export function previewError(message: string): MobileFilePreviewResult {
  const normalized = message.toLowerCase()
  if (normalized === 'binary_file' || normalized.includes('binary_file')) {
    return {
      status: 'error',
      message: translate(
        'files.filePreviewResponse.binaryUnavailable',
        'Binary preview unavailable'
      ),
      reconnect: false
    }
  }
  if (normalized === 'file_too_large' || normalized.includes('file_too_large')) {
    return {
      status: 'error',
      message: translate(
        'files.filePreviewResponse.fileTooLarge',
        'File too large for mobile preview'
      ),
      reconnect: false
    }
  }
  if (normalized === 'not_utf8' || normalized === 'not-utf8') {
    return {
      status: 'error',
      message: translate(
        'files.filePreviewScreen.notUtf8',
        "This file isn't UTF-8 text, so it can't be saved here"
      ),
      reconnect: false
    }
  }
  if (isTerminalArtifactGrantError(normalized)) {
    return {
      status: 'error',
      message: translate(
        'files.filePreviewResponse.reloadBeforeSaving',
        'Reload preview before saving'
      ),
      reconnect: false
    }
  }
  if (
    normalized.includes('remote connection dropped') ||
    normalized.includes('provider unavailable') ||
    normalized.includes('disconnected') ||
    normalized.includes('reconnect the ssh target')
  ) {
    return {
      status: 'error',
      message: translate(
        'files.filePreviewResponse.filesystemUnreachable',
        'Unable to reach the desktop filesystem'
      ),
      reconnect: true
    }
  }
  if (
    normalized.includes('enoent') ||
    normalized.includes('no such file') ||
    normalized.includes('not found') ||
    normalized.includes('does not exist')
  ) {
    return {
      status: 'error',
      message: translate('files.filePreviewResponse.fileNotFound', 'File not found'),
      reconnect: false
    }
  }
  return {
    status: 'error',
    message: translate('files.filePreviewResponse.loadFailed', 'Unable to load preview'),
    reconnect: false
  }
}

export function formatPreviewByteLength(
  byteLength: number,
  t: Translate,
  locale: SupportedUiLocale
): string {
  const intlLocale = intlLocaleFor(locale)
  if (!Number.isFinite(byteLength) || byteLength < 0) {
    return t('files.filePreviewResponse.unknownSize', 'unknown size')
  }
  if (byteLength < 1024) {
    return t('files.filePreviewResponse.bytes', '{{size}} B', {
      size: byteLength.toLocaleString(intlLocale, { useGrouping: false })
    })
  }
  const kilobytes = Math.round(byteLength / 1024)
  if (kilobytes < 1024) {
    return t('files.filePreviewResponse.kilobytes', '{{size}} KB', {
      size: kilobytes.toLocaleString(intlLocale, { useGrouping: false })
    })
  }
  return t('files.filePreviewResponse.megabytes', '{{size}} MB', {
    size: (byteLength / (1024 * 1024)).toLocaleString(intlLocale, {
      useGrouping: false,
      minimumFractionDigits: 1,
      maximumFractionDigits: 1
    })
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function normalizeImagePreviewResult(result: unknown): MobileFilePreviewResult {
  if (!isRecord(result)) {
    return previewError('binary_file')
  }
  const preview = result
  if (
    preview.isBinary !== true ||
    preview.isImage !== true ||
    typeof preview.mimeType !== 'string' ||
    preview.mimeType.length === 0 ||
    typeof preview.content !== 'string' ||
    preview.content.length === 0
  ) {
    return previewError('binary_file')
  }
  return {
    status: 'ready',
    kind: 'image',
    dataUri: `data:${preview.mimeType};base64,${preview.content}`
  }
}

function normalizeTextPreviewResult(
  relativePath: string,
  result: unknown
): MobileFilePreviewResult {
  if (!isRecord(result)) {
    return previewError('Unable to load preview')
  }
  const preview = result
  if (preview.isBinary === true) {
    return previewError('binary_file')
  }
  if (typeof preview.content !== 'string') {
    return previewError('Unable to load preview')
  }
  const kind = textKindForPreviewPath(relativePath)
  if (preview.content.length === 0) {
    return { status: 'empty', kind }
  }
  return {
    status: 'ready',
    kind,
    content: preview.content,
    truncated: preview.truncated === true,
    byteLength:
      typeof preview.byteLength === 'number' ? preview.byteLength : preview.content.length,
    ...(preview.decodedLegacy === true ? { decodedLegacy: true as const } : {})
  }
}

function textKindForPreviewPath(relativePath: string): MobileFilePreviewTextKind {
  const artifactKind = classifyMobileArtifact(relativePath)
  if (artifactKind === 'html') {
    return 'html'
  }
  if (artifactKind === 'vector') {
    return 'svg'
  }
  return isMarkdownPath(relativePath) ? 'markdown' : 'text'
}

export function terminalArtifactWriteOutcome(
  write: { accepted: true; payload: unknown } | { accepted: false; refusal: RpcFailure['error'] }
): MobileFilePreviewResult | { status: 'saved' } {
  if (!write.accepted) {
    return previewErrorFromRefusal(write.refusal)
  }
  const result = parseFileWriteResult(write.payload)
  if (result.ok) {
    return { status: 'saved' }
  }
  if (result.diskConflict === 'not-utf8') {
    return previewError('not_utf8')
  }
  return result.diskConflict === 'changed'
    ? terminalArtifactPreviewChangedError()
    : previewError('File not found')
}

export function saveErrorMessageFromPreviewResult(result: MobileFilePreviewResult): string {
  return result.status === 'error' || result.status === 'waiting'
    ? result.message
    : translate('files.filePreviewScreen.saveFailed', 'Unable to save file')
}
