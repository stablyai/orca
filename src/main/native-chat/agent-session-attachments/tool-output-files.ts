// Tool-returned files live once in the attachment store; the journal and wire carry only their paths.

import {
  AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT,
  AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES,
  base64DecodedByteLength
} from '../../../shared/agent-session/agent-session-attachments'
import { MEDIA_FILE_MIME_TYPES } from '../../../shared/file-preview/media-mime-types'
import { assertRasterImagePreviewWithinLimits } from '../../../shared/file-preview/raster-image-preview-limits'
import {
  nativeChatOutputFileLinkPath,
  nativeChatOutputFiles,
  type NativeChatOutputFiles
} from '../../../shared/native-chat/media/native-chat-output-files'
import { LOCAL_PREVIEWABLE_BINARY_MAX_BYTES } from '../../runtime/files/file-preview-budget'
import { getAgentSessionAttachmentStore } from './agent-session-attachment-store-registry'

// Raster only: SVG is script-capable markup, not a picture tile.
const RASTER_EXTENSIONS = new Map([
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/gif', '.gif'],
  ['image/webp', '.webp'],
  ['image/bmp', '.bmp']
])

const MEDIA_EXTENSIONS = new Map([
  // Reversed so a type's first listed extension wins.
  ...Object.entries(MEDIA_FILE_MIME_TYPES)
    .toReversed()
    .map(([extension, mimeType]): [string, string] => [mimeType, extension]),
  ['audio/mp3', '.mp3'],
  ['audio/wave', '.wav'],
  ['audio/x-wav', '.wav'],
  ['audio/vnd.wave', '.wav'],
  ['audio/m4a', '.m4a'],
  ['audio/x-m4a', '.m4a'],
  ['audio/x-flac', '.flac'],
  ['audio/opus', '.opus'],
  ['audio/webm', '.webm']
])

type OutputPart = { mimeType: string; data: string } | { path: string }

function record(value: unknown): Record<string, unknown> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: any object reads as unknown-valued keys.
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
}

function inline(mimeType: unknown, data: unknown): OutputPart | null {
  if (typeof mimeType !== 'string' || typeof data !== 'string') {
    return null
  }
  const type = mimeType.split(';')[0]!.trim().toLowerCase()
  return RASTER_EXTENSIONS.has(type) || MEDIA_EXTENSIONS.has(type) ? { mimeType: type, data } : null
}

function dataUrl(url: unknown): OutputPart | null {
  const match = typeof url === 'string' ? /^data:([^,]*);base64,/i.exec(url) : null
  return match ? inline(match[1], match.input.slice(match[0].length)) : null
}

/** A picture, sound or video in one part of an MCP, ACP, Codex or Claude tool result. */
function outputPart(value: unknown): OutputPart | null {
  const part = record(value)
  switch (part.type) {
    // ACP wraps each part.
    case 'content':
      return outputPart(part.content)
    case 'image': {
      const source = record(part.source)
      return inline(part.mimeType ?? source.media_type, part.data ?? source.data)
    }
    case 'audio':
      return inline(part.mimeType, part.data)
    case 'resource': {
      const resource = record(part.resource)
      return inline(resource.mimeType, resource.blob)
    }
    case 'resource_link': {
      const path = typeof part.uri === 'string' ? nativeChatOutputFileLinkPath(part.uri) : null
      return path === null ? null : { path }
    }
    case 'inputImage':
      return dataUrl(part.imageUrl)
    case 'inputAudio':
      return dataUrl(part.audioUrl)
    default:
      return null
  }
}

export function isToolOutputFile(part: unknown): boolean {
  return outputPart(part) !== null
}

function storeOutput(mimeType: string, data: string): string | null {
  const store = getAgentSessionAttachmentStore()
  const image = RASTER_EXTENSIONS.get(mimeType)
  const extension = image ?? MEDIA_EXTENSIONS.get(mimeType)
  if (!extension || !store || (image && tooLargeToPreview(base64DecodedByteLength(data)))) {
    return null
  }
  const bytes = Buffer.from(data, 'base64')
  if (bytes.length === 0 || (image && tooLargeToPreview(bytes.length))) {
    return null
  }
  if (!image) {
    return store.storeContent(bytes, extension, mimeType.startsWith('audio/') ? 'audio' : 'video')
  }
  try {
    // Agent bytes are untrusted: refuse non-images and decode bombs before any client draws them.
    assertRasterImagePreviewWithinLimits(bytes, mimeType)
    return store.storeContent(bytes, extension)
  } catch {
    return null
  }
}

function tooLargeToPreview(byteLength: number): boolean {
  return byteLength > LOCAL_PREVIEWABLE_BINARY_MAX_BYTES
}

/** Paths of the files a tool result holds; the store dedupes re-sent bytes. */
export function storeToolOutputFiles(content: unknown): NativeChatOutputFiles {
  const paths: string[] = []
  let count = 0
  let total = 0
  for (const value of Array.isArray(content) ? content : []) {
    const part = outputPart(value)
    if (!part) {
      continue
    }
    total += 'data' in part ? base64DecodedByteLength(part.data) : 0
    if (
      ++count > AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT ||
      total > AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES
    ) {
      break
    }
    const path = 'path' in part ? part.path : storeOutput(part.mimeType, part.data)
    if (path) {
      paths.push(path)
    }
  }
  return nativeChatOutputFiles(paths)
}
