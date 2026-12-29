import {
  detectImageFileExtension,
  detectImageFileSignature
} from '../../../../src/shared/file-content/image-file-signature'
import { filePreviewForPath } from '../../../../src/shared/file-preview/file-preview-kind'
import { mobileFileMediaMime } from '../../files/media/mobile-file-media'
import { mobileFileExtensionForMime } from '../media-picking/mobile-picked-file-name'

export const UNKNOWN_SHARE_MIME = 'application/octet-stream'

// Bound shared filenames so Android FileProvider paths and target apps never reject long segments.
const MAX_SHARE_FILE_NAME_LENGTH = 120

const GENERIC_SHARE_MIMES = new Set([UNKNOWN_SHARE_MIME, 'binary/octet-stream'])

const GENERIC_TEMP_EXTENSIONS = new Set(['bin', 'tmp', 'part'])

const EXTRA_MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.xml': 'application/xml',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.zip': 'application/zip',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.tiff': 'image/tiff',
  '.tif': 'image/tiff'
}

const IMAGE_MIME_BY_DETECTED_EXTENSION: Readonly<Record<string, string>> = {
  heic: 'image/heic',
  heif: 'image/heif',
  avif: 'image/avif',
  tiff: 'image/tiff',
  bmp: 'image/bmp'
}

const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d]

function normalizeMime(mime: string | null | undefined): string | null {
  const base = mime?.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  return base.includes('/') ? base : null
}

function splitNameExtension(name: string): { stem: string; extension: string } {
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) {
    return { stem: name, extension: '' }
  }
  const extension = name.slice(dot + 1)
  if (!/^[a-z0-9]{1,12}$/i.test(extension)) {
    return { stem: name, extension: '' }
  }
  return { stem: name.slice(0, dot), extension }
}

function truncatePreservingExtension(name: string): string {
  if (name.length <= MAX_SHARE_FILE_NAME_LENGTH) {
    return name
  }
  const { stem, extension } = splitNameExtension(name)
  if (!extension) {
    return name.slice(0, MAX_SHARE_FILE_NAME_LENGTH).replace(/[\s.]+$/, '') || 'attachment'
  }
  const suffix = `.${extension}`
  const budget = Math.max(1, MAX_SHARE_FILE_NAME_LENGTH - suffix.length)
  const shortened = stem.slice(0, budget).replace(/[\s.]+$/, '')
  return `${shortened || 'attachment'}${suffix}`
}

function lastPathSegment(raw: string): string {
  const segments = raw.split(/[/\\]+/).filter((segment) => segment.length > 0)
  return segments.at(-1) ?? ''
}

function mimeTypeFromFileName(fileName: string | null | undefined): string | null {
  if (!fileName) {
    return null
  }
  const segment = lastPathSegment(fileName)
  if (!segment) {
    return null
  }
  const preview = filePreviewForPath(segment)?.mimeType
  if (preview) {
    return preview
  }
  const media = mobileFileMediaMime(segment)
  if (media) {
    return media
  }
  const { extension } = splitNameExtension(segment)
  return extension ? (EXTRA_MIME_BY_EXTENSION[`.${extension.toLowerCase()}`] ?? null) : null
}

function detectHeaderMimeType(headerBytes: Uint8Array | null | undefined): string | null {
  if (!headerBytes || headerBytes.byteLength === 0) {
    return null
  }
  const image = detectImageFileSignature(headerBytes)
  if (image) {
    return image.mimeType
  }
  const imageExtension = detectImageFileExtension(headerBytes)
  if (imageExtension) {
    return IMAGE_MIME_BY_DETECTED_EXTENSION[imageExtension] ?? null
  }
  if (
    headerBytes.byteLength >= PDF_SIGNATURE.length &&
    PDF_SIGNATURE.every((byte, index) => headerBytes[index] === byte)
  ) {
    return 'application/pdf'
  }
  return null
}

function stripControlChars(value: string): string {
  let result = ''
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code >= 0x20 && code !== 0x7f) {
      result += value[index]
    }
  }
  return result
}

/** Sanitizes a candidate attachment name into a single safe filename segment, or null when empty. */
export function sanitizeShareFileName(rawName: string | null | undefined): string | null {
  if (!rawName) {
    return null
  }
  const segment = lastPathSegment(rawName)
  if (!segment || segment === '.' || segment === '..') {
    return null
  }
  const cleaned = stripControlChars(segment)
    .replace(/[<>:"|?*]+/g, '_')
    .replace(/_+/g, '_')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[\s.]+$/, '')
  if (!cleaned) {
    return null
  }
  const { stem, extension } = splitNameExtension(cleaned)
  if (!extension) {
    const plain = cleaned.replace(/^_+/, '').replace(/[_\s.]+$/, '')
    return plain ? truncatePreservingExtension(plain) : null
  }
  const cleanStem = stem.replace(/[_\s.]+$/, '')
  if (!cleanStem) {
    return null
  }
  return truncatePreservingExtension(`${cleanStem}.${extension}`)
}

/** Derives a concrete share MIME type from known metadata, filename extension, or file header bytes. */
export function resolveShareMimeType(options: {
  fileName?: string | null
  knownMimeType?: string | null
  headerBytes?: Uint8Array | null
}): string {
  const known = normalizeMime(options.knownMimeType)
  if (known && !GENERIC_SHARE_MIMES.has(known)) {
    return known
  }
  const fromName = mimeTypeFromFileName(options.fileName)
  if (fromName) {
    return fromName
  }
  const fromHeader = detectHeaderMimeType(options.headerBytes)
  if (fromHeader) {
    return fromHeader
  }
  return UNKNOWN_SHARE_MIME
}

/** Builds a safe single-segment share filename with a matching extension when MIME is known. */
export function resolveShareFileName(options: {
  originalName?: string | null
  cachedName?: string | null
  mimeType?: string | null
  fallbackStem?: string
}): string {
  const base =
    sanitizeShareFileName(options.originalName) ??
    sanitizeShareFileName(options.cachedName) ??
    sanitizeShareFileName(options.fallbackStem) ??
    'attachment'
  const mime = normalizeMime(options.mimeType)
  const preferredExt =
    mime && !GENERIC_SHARE_MIMES.has(mime) ? mobileFileExtensionForMime(mime) : ''
  if (!preferredExt) {
    return truncatePreservingExtension(base)
  }
  const { stem, extension } = splitNameExtension(base)
  if (!extension) {
    return truncatePreservingExtension(`${base}.${preferredExt}`)
  }
  const lowerExt = extension.toLowerCase()
  if (GENERIC_TEMP_EXTENSIONS.has(lowerExt)) {
    return truncatePreservingExtension(`${stem}.${preferredExt}`)
  }
  if (lowerExt === preferredExt || mimeTypeFromFileName(base) === mime) {
    return truncatePreservingExtension(base)
  }
  if (mimeTypeFromFileName(base) !== null) {
    return truncatePreservingExtension(base)
  }
  return truncatePreservingExtension(`${base}.${preferredExt}`)
}

/** Resolves both the final safe filename (with extension) and MIME type for sharing a cached file. */
export function resolveShareAttachment(options: {
  originalName?: string | null
  cachedName?: string | null
  knownMimeType?: string | null
  headerBytes?: Uint8Array | null
  fallbackStem?: string
}): { fileName: string; mimeType: string } {
  const mimeType = resolveShareMimeType({
    fileName: options.originalName ?? options.cachedName,
    knownMimeType: options.knownMimeType,
    headerBytes: options.headerBytes
  })
  const fileName = resolveShareFileName({
    originalName: options.originalName,
    cachedName: options.cachedName,
    mimeType,
    fallbackStem: options.fallbackStem
  })
  return { fileName, mimeType }
}
