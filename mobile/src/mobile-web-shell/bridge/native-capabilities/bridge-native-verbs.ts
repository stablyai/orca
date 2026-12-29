import * as z from 'zod'
import { isChatAttachmentStorePath } from '../../../../../src/shared/native-chat/attachments/native-chat-text-attachment-references'
import {
  audioReadParamsSchema,
  audioReadResultSchema,
  audioStartParamsSchema,
  audioStartResultSchema,
  audioStopParamsSchema,
  audioStopResultSchema
} from './bridge-audio-verbs'
import {
  mediaPickParamsSchema,
  mediaPickResultSchema,
  mediaReadParamsSchema,
  mediaReadResultSchema,
  mediaReleaseParamsSchema,
  mediaReleaseResultSchema,
  mediaNameParamsSchema,
  mediaNameResultSchema,
  mediaSkippedParamsSchema,
  mediaSkippedResultSchema,
  BRIDGE_MEDIA_READ_MAX_BYTES
} from './bridge-media-verbs'
import { APP_PAGE_VERBS, APP_PAGE_VERB_NAMES } from './app-page-verbs'
import { imageParamsSchema, imageResultSchema } from './bridge-image-verbs'
import {
  isSafeBridgeRelativePath,
  videoSaveParamsSchema,
  videoSaveResultSchema
} from './bridge-video-save-verb'
import { BRIDGE_SPEECH_VERB, speechParamsSchema, speechResultSchema } from './bridge-speech-verbs'
import { BRIDGE_STORE_VERB, storeParamsSchema, storeResultSchema } from './bridge-store-verb'
import {
  BRIDGE_SHARED_AGENTS_VERB,
  sharedAgentsParamsSchema,
  sharedAgentsResultSchema
} from './bridge-shared-agents-verb'
import {
  BRIDGE_DIRECT_PAIRINGS_VERB,
  directPairingsParamsSchema,
  directPairingsResultSchema
} from './bridge-direct-pairings-verb'
import { PAGE_STORAGE_MAX_KEY_CHARS } from '../../page-storage/page-storage-keys'
import {
  isOfficeDocumentMime,
  mobileFileMediaMime,
  PDF_MIME_TYPE
} from '../../../files/media/mobile-file-media'
import { BRIDGE_MAX_EXTERNAL_LINK_CHARS } from '../protocol/bridge-caps'
import { IMPORTED_TERMINAL_FONT_FILE_NAME_PATTERN } from '../../../terminal/fonts/imported-terminal-font'

// Fence native-prefixed requests on-device; desktop allowlist refusal alone would hide leaked forwarding and depend on desktop version.
// Native replies use existing frames/in-flight caps without runtime _meta; adding a verb needs a table row and handler, never a new frame kind.
export const BRIDGE_NATIVE_METHOD_PREFIX = 'native.'

export const BRIDGE_NATIVE_VERB_NAMES = [
  'native.clipboard.write',
  'native.clipboard.read',
  'native.media.pick',
  'native.media.read',
  'native.media.release',
  'native.media.name',
  'native.media.skipped',
  'native.audio.start',
  'native.audio.read',
  'native.audio.stop',
  'native.storage.read',
  'native.pdf.view',
  'native.document.view',
  'native.file.share',
  'native.video.save',
  'native.image.act',
  BRIDGE_SPEECH_VERB,
  BRIDGE_STORE_VERB,
  'native.a11y.announce',
  'native.link.open',
  'native.font.read',
  BRIDGE_SHARED_AGENTS_VERB,
  BRIDGE_DIRECT_PAIRINGS_VERB,
  ...APP_PAGE_VERB_NAMES
] as const

export type BridgeNativeVerb = (typeof BRIDGE_NATIVE_VERB_NAMES)[number]

// Served by downloading a workspace file for a system viewer, sheet or the gallery.
export type BridgeHostFileVerb = Extract<
  BridgeNativeVerb,
  'native.pdf.view' | 'native.document.view' | 'native.file.share' | 'native.video.save'
>

export function isBridgeHostFileVerb(verb: BridgeNativeVerb): verb is BridgeHostFileVerb {
  return (
    verb === 'native.pdf.view' ||
    verb === 'native.document.view' ||
    verb === 'native.file.share' ||
    verb === 'native.video.save'
  )
}

// Keep clipboard reads text-only; images use media.pick and chunked reads instead of exceeding inline reply limits.
export const BRIDGE_CLIPBOARD_MIMES = ['text'] as const

export type BridgeClipboardMime = (typeof BRIDGE_CLIPBOARD_MIMES)[number]

const mimeSchema = z.enum(BRIDGE_CLIPBOARD_MIMES)

// Validate page params and shell results against one contract before dispatch/reply.
export type BridgeNativeVerbSpec = {
  params: z.ZodType
  result: z.ZodType
  // Served through the desktop, so it waits for this connection's verdict like any request; the rest never leave the phone.
  desktop?: true
}

// Let the frame cap bound clipboard writes and the normal reply cap bound reads; a separate text cap would reject values the transport already accepts.
// Export concrete schemas for typed handler parsing; the dispatch table widens them to ZodType.
// Reject extra params so mixed-version builds cannot silently ignore a field the caller relies on.
export const clipboardWriteParamsSchema = z.strictObject({ mime: mimeSchema, value: z.string() })
export const clipboardReadParamsSchema = z.strictObject({ mime: mimeSchema })

export const clipboardWriteResultSchema = z.strictObject({ written: z.boolean() })
export const clipboardReadResultSchema = z.strictObject({ value: z.string() })

export const storageReadParamsSchema = z.strictObject({
  key: z.string().min(1).max(PAGE_STORAGE_MAX_KEY_CHARS)
})
export const storageReadResultSchema = z.strictObject({ value: z.string().nullable() })

// The shell downloads the file itself; page bytes would need staging verbs and exceed the frame cap.
// Bridge requests cannot be cancelled, so a preview the user left sends cancel; one verb keeps routes within the grant ceiling.
// A chat attachment names its file in the host's attachment store instead of a workspace.
function chatAttachmentOpenSchema(isType: (path: string) => boolean) {
  return z.strictObject({
    action: z.literal('open'),
    attachmentPath: z.string().refine((path) => isChatAttachmentStorePath(path) && isType(path)),
    executionHost: z.templateLiteral(['runtime:', z.string().min(1)]).optional()
  })
}

export const pdfViewParamsSchema = z.union([
  z.strictObject({
    action: z.literal('open'),
    worktreeId: z.string().min(1),
    relativePath: z.string().refine((path) => mobileFileMediaMime(path) === PDF_MIME_TYPE),
    executionHost: z.templateLiteral(['runtime:', z.string().min(1)]).optional()
  }),
  chatAttachmentOpenSchema((path) => mobileFileMediaMime(path) === PDF_MIME_TYPE),
  z.strictObject({ action: z.literal('cancel') })
])
export const pdfViewResultSchema = z.strictObject({})

// Distributes over the workspace and chat-attachment forms of an open.
type OpenParams<T> = T extends { action: 'open' } ? Omit<T, 'action'> : never

export type BridgePdfOpenParams = OpenParams<z.infer<typeof pdfViewParamsSchema>>

// As native.pdf.view, for Office files. A separate verb, so a shell that only opens PDFs never advertises it and the page asks for an update.
export const documentViewParamsSchema = z.union([
  z.strictObject({
    action: z.literal('open'),
    worktreeId: z.string().min(1),
    relativePath: z
      .string()
      .refine(
        (path) =>
          isSafeBridgeRelativePath(path) && isOfficeDocumentMime(mobileFileMediaMime(path) ?? '')
      ),
    executionHost: z.templateLiteral(['runtime:', z.string().min(1)]).optional()
  }),
  chatAttachmentOpenSchema((path) => isOfficeDocumentMime(mobileFileMediaMime(path) ?? '')),
  z.strictObject({ action: z.literal('cancel') })
])
export const documentViewResultSchema = z.strictObject({})

export type BridgeDocumentOpenParams = OpenParams<z.infer<typeof documentViewParamsSchema>>

// As native.pdf.view, for any file: the shell downloads it and opens the system share sheet. Cancel abandons a download the user walked away from.
export const fileShareParamsSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('open'),
    worktreeId: z.string().min(1),
    relativePath: z.string().min(1),
    executionHost: z.templateLiteral(['runtime:', z.string().min(1)]).optional()
  }),
  z.strictObject({ action: z.literal('cancel') })
])
export const fileShareResultSchema = z.strictObject({})

export type BridgeFileShareParams = Omit<
  Extract<z.infer<typeof fileShareParamsSchema>, { action: 'open' }>,
  'action'
>

// The page has no announce call of its own (RNW's is a no-op); the shell speaks for it. Long text is a page bug, so it is refused.
export const a11yAnnounceParamsSchema = z.strictObject({ message: z.string().min(1).max(500) })
// announced:false when the shell leaves it to the page's live region (Android, where TalkBack reads it).
export const a11yAnnounceResultSchema = z.strictObject({ announced: z.boolean() })

// The externalLink notify has no reply; this says whether an app on the phone took the link.
export const linkOpenParamsSchema = z.strictObject({
  url: z.string().min(1).max(BRIDGE_MAX_EXTERNAL_LINK_CHARS)
})
export const linkOpenResultSchema = z.strictObject({ opened: z.boolean() })

/** The media read's range: it fits a reply frame and is a multiple of three, so the page joins each chunk's base64 without decoding. */
export const BRIDGE_TERMINAL_FONT_CHUNK_BYTES = BRIDGE_MEDIA_READ_MAX_BYTES

// The imported terminal font, a range at a time; only a file name this app writes names one.
export const terminalFontReadParamsSchema = z.strictObject({
  fileName: z.string().regex(IMPORTED_TERMINAL_FONT_FILE_NAME_PATTERN),
  offset: z.number().int().min(0)
})
export const terminalFontReadResultSchema = z.strictObject({
  size: z.number().int().min(0),
  base64: z.string()
})

export const BRIDGE_NATIVE_VERBS: Readonly<Record<BridgeNativeVerb, BridgeNativeVerbSpec>> = {
  'native.clipboard.write': {
    params: clipboardWriteParamsSchema,
    result: clipboardWriteResultSchema
  },
  'native.clipboard.read': {
    params: clipboardReadParamsSchema,
    result: clipboardReadResultSchema
  },
  'native.media.pick': {
    params: mediaPickParamsSchema,
    result: mediaPickResultSchema
  },
  'native.media.read': {
    params: mediaReadParamsSchema,
    result: mediaReadResultSchema
  },
  'native.media.release': {
    params: mediaReleaseParamsSchema,
    result: mediaReleaseResultSchema
  },
  'native.media.name': {
    params: mediaNameParamsSchema,
    result: mediaNameResultSchema
  },
  'native.media.skipped': {
    params: mediaSkippedParamsSchema,
    result: mediaSkippedResultSchema
  },
  'native.audio.start': {
    params: audioStartParamsSchema,
    result: audioStartResultSchema
  },
  'native.audio.read': {
    params: audioReadParamsSchema,
    result: audioReadResultSchema
  },
  'native.audio.stop': {
    params: audioStopParamsSchema,
    result: audioStopResultSchema
  },
  'native.storage.read': {
    params: storageReadParamsSchema,
    result: storageReadResultSchema
  },
  'native.pdf.view': {
    params: pdfViewParamsSchema,
    result: pdfViewResultSchema,
    desktop: true
  },
  'native.document.view': {
    params: documentViewParamsSchema,
    result: documentViewResultSchema,
    desktop: true
  },
  'native.file.share': {
    params: fileShareParamsSchema,
    result: fileShareResultSchema,
    desktop: true
  },
  'native.video.save': {
    params: videoSaveParamsSchema,
    result: videoSaveResultSchema,
    desktop: true
  },
  'native.image.act': {
    params: imageParamsSchema,
    result: imageResultSchema
  },
  [BRIDGE_SPEECH_VERB]: {
    params: speechParamsSchema,
    result: speechResultSchema
  },
  [BRIDGE_STORE_VERB]: {
    params: storeParamsSchema,
    result: storeResultSchema
  },
  'native.a11y.announce': {
    params: a11yAnnounceParamsSchema,
    result: a11yAnnounceResultSchema
  },
  'native.link.open': {
    params: linkOpenParamsSchema,
    result: linkOpenResultSchema
  },
  'native.font.read': {
    params: terminalFontReadParamsSchema,
    result: terminalFontReadResultSchema
  },
  [BRIDGE_SHARED_AGENTS_VERB]: {
    params: sharedAgentsParamsSchema,
    result: sharedAgentsResultSchema
  },
  [BRIDGE_DIRECT_PAIRINGS_VERB]: {
    params: directPairingsParamsSchema,
    result: directPairingsResultSchema
  },
  ...APP_PAGE_VERBS
}

export function isBridgeNativeMethod(method: string): boolean {
  return method.startsWith(BRIDGE_NATIVE_METHOD_PREFIX)
}

export function readBridgeNativeVerb(method: string): BridgeNativeVerb | null {
  return BRIDGE_NATIVE_VERB_NAMES.find((verb) => verb === method) ?? null
}

// Unknown native methods count as desktop-bound so they wait like any request until refused.
export function isPhoneOnlyNativeVerb(method: string): boolean {
  const verb = readBridgeNativeVerb(method)
  return verb !== null && BRIDGE_NATIVE_VERBS[verb].desktop !== true
}

export type BridgeNativeVerbRefusal = 'unknown-verb' | 'ungranted' | 'invalid-params'

export const BRIDGE_NATIVE_VERB_REFUSAL_CODES = {
  'unknown-verb': 'native_verb_unknown',
  ungranted: 'native_verb_ungranted',
  'invalid-params': 'native_verb_params'
} as const

export type BridgeNativeVerbRead =
  | { ok: true; verb: BridgeNativeVerb; params: unknown }
  | { ok: false; refusal: BridgeNativeVerbRefusal; detail: string }

// Resolve method and per-route grant before dispatch; keep refusal reasons explicit for the page.
export function readBridgeNativeVerbCall(args: {
  method: string
  granted: readonly string[]
  params: unknown
}): BridgeNativeVerbRead {
  const verb = readBridgeNativeVerb(args.method)
  if (verb === null) {
    return {
      ok: false,
      refusal: 'unknown-verb',
      detail: `this build serves no verb named ${args.method}`
    }
  }
  if (!args.granted.includes(verb)) {
    return { ok: false, refusal: 'ungranted', detail: `the page was not granted ${verb}` }
  }
  const read = BRIDGE_NATIVE_VERBS[verb].params.safeParse(args.params)
  if (!read.success) {
    return {
      ok: false,
      refusal: 'invalid-params',
      detail: `${verb} was called with params it does not take`
    }
  }
  return { ok: true, verb, params: read.data }
}
