import { useMemo } from 'react'
import * as z from 'zod'
import { usePageBridgeClient } from '../../../transport/connection/client-context.web'
import {
  isRpcDeliveryUnknown,
  markRpcDeliveryUnknown
} from '../../../transport/rpc/rpc-delivery-ambiguity'
import {
  mediaNameResultSchema,
  mediaPickResultSchema,
  mediaReadResultSchema,
  mediaReleaseResultSchema,
  mediaSkippedResultSchema,
  type BridgeMediaChunk,
  type BridgeMediaItem,
  type BridgeMediaSkipped,
  type BridgeMediaSource
} from './bridge-media-verbs'
import {
  audioReadResultSchema,
  audioStartResultSchema,
  audioStopResultSchema,
  type BridgeAudioChunk
} from './bridge-audio-verbs'
import {
  clipboardReadResultSchema,
  a11yAnnounceResultSchema,
  clipboardWriteResultSchema,
  pdfViewResultSchema,
  documentViewResultSchema,
  fileShareResultSchema,
  type BridgeDocumentOpenParams,
  type BridgeFileShareParams,
  type BridgeClipboardMime,
  type BridgeNativeVerb,
  type BridgePdfOpenParams
} from './bridge-native-verbs'
import {
  browserLocalResultSchema,
  browserViewResultSchema,
  type BridgeBrowserLocalParams,
  type BridgeBrowserViewResult,
  type BridgeBrowserViewFrame,
  type BridgeBrowserViewShowParams
} from './bridge-browser-verbs'
import { imageResultSchema, type BridgeImageRunParams } from './bridge-image-verbs'
import { videoSaveResultSchema } from './bridge-video-save-verb'
import {
  BRIDGE_SPEECH_VERB,
  speechCancelResultSchema,
  speechFinishResultSchema,
  speechReadResultSchema,
  speechStartResultSchema,
  speechStatusResultSchema,
  type BridgeSpeechFinish,
  type BridgeSpeechRead,
  type BridgeSpeechStartResult,
  type BridgeSpeechStatusResult
} from './bridge-speech-verbs'

// Use ordinary request frames/caps, served only on-device. Refuse ungranted verbs before posting and parse results because the installed shell can differ from this page build.
export type NativeVerbs = {
  granted: boolean
  // Check clipboard grants per verb; a read-only route must not appear unable to read because the combined read/write flag is false.
  canWriteClipboardText: boolean
  canReadClipboardText: boolean
  // Require pick/read/release together; swallowed release refusal would retain every staged file until TTL and exhaust eight handles. Clipboard image availability uses the same complete path.
  canPickMedia: boolean
  canNameMedia: boolean
  canReadMediaSkipped: boolean
  writeClipboardText: (value: string) => Promise<boolean>
  readClipboardText: () => Promise<string>
  pickMedia: (source: BridgeMediaSource, multiple: boolean) => Promise<readonly BridgeMediaItem[]>
  readMedia: (handle: string, offset: number, length: number) => Promise<BridgeMediaChunk>
  releaseMedia: (handle: string) => Promise<boolean>
  nameMedia: (handle: string) => Promise<string | null>
  readMediaSkipped: () => Promise<BridgeMediaSkipped>
  startAudio: (sampleRate: number) => Promise<z.infer<typeof audioStartResultSchema>>
  readAudio: (maxBytes: number) => Promise<BridgeAudioChunk>
  // Stop carries final ring audio; stopped:false is normal after a repeated stop or an OS-ended capture.
  stopAudio: () => Promise<z.infer<typeof audioStopResultSchema>>
  canOpenPdf: boolean
  openPdf: (params: BridgePdfOpenParams) => Promise<void>
  cancelPdf: () => Promise<void>
  canOpenDocuments: boolean
  openDocument: (params: BridgeDocumentOpenParams) => Promise<void>
  cancelDocument: () => Promise<void>
  canShareFiles: boolean
  shareFile: (params: BridgeFileShareParams) => Promise<void>
  cancelFileShare: () => Promise<void>
  canSaveVideos: boolean
  saveVideo: (params: BridgeFileShareParams) => Promise<void>
  cancelVideoSave: () => Promise<void>
  canActOnImages: boolean
  stageImage: (offset: number, base64: string) => Promise<void>
  runImageAction: (params: BridgeImageRunParams) => Promise<void>
  canOpenLocalBrowser: boolean
  // Resolves once the shell shows the tab in its own web view.
  openLocalBrowser: (params: BridgeBrowserLocalParams) => Promise<void>
  canPlaceLocalBrowser: boolean
  // Resolves when the placed view ends, with why.
  placeLocalBrowser: (params: BridgeBrowserViewShowParams) => Promise<BridgeBrowserViewResult>
  moveLocalBrowser: (id: string, frame: BridgeBrowserViewFrame) => Promise<void>
  removeLocalBrowser: (id: string) => Promise<void>
  adoptLocalBrowserUrl: (id: string, url: string) => Promise<void>
  // Without it dictation goes to the computer exactly as before.
  canRecognizeSpeech: boolean
  speechStatus: (locale: string) => Promise<BridgeSpeechStatusResult>
  speechStart: (locale: string) => Promise<BridgeSpeechStartResult>
  speechRead: () => Promise<BridgeSpeechRead>
  speechFinish: () => Promise<BridgeSpeechFinish>
  speechCancel: () => Promise<void>
  // Older shells lack it; the page then keeps its live region, which VoiceOver may not read.
  canAnnounce: boolean
  // True when the shell spoke it.
  announce: (message: string) => Promise<boolean>
}

// Expose stable reason codes, including local ungranted and frame refusals. Unknown newer-shell codes floor to unreported so caller switches remain exhaustive.
// Messages are display copy, never a contract, and handler-private text never crosses.
export class NativeVerbError extends Error {
  readonly reason: NativeVerbReason

  constructor(reason: NativeVerbReason, message: string) {
    super(message)
    this.name = 'NativeVerbError'
    this.reason = reason
  }
}

// Parse arbitrary rejection code into its checked shape; Error itself declares no code property.
const shellCodedErrorSchema = z.object({ code: z.string() })

export const NATIVE_VERB_REASONS = [
  'ungranted',
  'native_verb_unknown',
  'native_verb_ungranted',
  'native_verb_params',
  'native_verb_result',
  'native_verb_out_of_scope',
  'native_verb_failed',
  'native_media_handle_unknown',
  'native_media_range',
  'native_media_handle_cap',
  'native_media_too_large',
  'native_media_permission_denied',
  'native_verb_not_a_stream',
  'native_audio_not_capturing',
  'native_pdf_no_viewer',
  'native_document_no_viewer',
  'native_pdf_host_outdated',
  'native_file_host_outdated',
  'native_image_permission_denied',
  'native_verb_not_a_verb',
  'bridge_cap_exceeded',
  'bridge_host_disposed',
  'reply-too-large',
  'unreported'
] as const

export type NativeVerbReason = (typeof NATIVE_VERB_REASONS)[number]

const reasonSchema = z.enum(NATIVE_VERB_REASONS)

// Floor unknown newer-shell codes rather than let exhaustive caller switches fall off the end.
function nativeVerbReason(error: unknown): NativeVerbReason {
  const coded = shellCodedErrorSchema.safeParse(error)
  if (!coded.success) {
    return 'unreported'
  }
  const known = reasonSchema.safeParse(coded.data.code)
  return known.success ? known.data : 'unreported'
}

export function useNativeVerbs(): NativeVerbs {
  const client = usePageBridgeClient()

  return useMemo<NativeVerbs>(() => {
    const has = (verb: string): boolean =>
      client.getShellSession()?.grants.native.includes(verb) === true

    // Parse with the verb schema inside this catch; caller-side parsing would leak bare ZodError outside the promised refusal shape.
    async function call<Value>(
      verb: BridgeNativeVerb,
      params: unknown,
      result: z.ZodType<Value>
    ): Promise<Value> {
      if (!has(verb)) {
        throw new NativeVerbError('ungranted', `this shell did not grant ${verb}`)
      }
      try {
        const reply = await client.callNativeVerb(verb, params)
        return result.parse(reply.result)
      } catch (error) {
        if (error instanceof NativeVerbError) {
          throw error
        }
        const wrapped = new NativeVerbError(
          nativeVerbReason(error),
          error instanceof Error ? error.message : `${verb} failed`
        )
        // Only Save keeps the mark: on a phone file read, an upload would take it for a dropped connection.
        throw verb === 'native.video.save' && isRpcDeliveryUnknown(error)
          ? markRpcDeliveryUnknown(wrapped)
          : wrapped
      }
    }

    const mime: BridgeClipboardMime = 'text'
    const canWriteClipboardText = has('native.clipboard.write')
    const canReadClipboardText = has('native.clipboard.read')
    return {
      granted: canWriteClipboardText && canReadClipboardText,
      canWriteClipboardText,
      canReadClipboardText,
      canPickMedia:
        has('native.media.pick') && has('native.media.read') && has('native.media.release'),
      canNameMedia: has('native.media.name'),
      canReadMediaSkipped: has('native.media.skipped'),
      writeClipboardText: async (value) =>
        (await call('native.clipboard.write', { mime, value }, clipboardWriteResultSchema)).written,
      readClipboardText: async () =>
        (await call('native.clipboard.read', { mime }, clipboardReadResultSchema)).value,
      pickMedia: async (source, multiple) =>
        (await call('native.media.pick', { source, multiple }, mediaPickResultSchema)).items,
      readMedia: (handle, offset, length) =>
        call('native.media.read', { handle, offset, length }, mediaReadResultSchema),
      releaseMedia: async (handle) =>
        (await call('native.media.release', { handle }, mediaReleaseResultSchema)).released,
      nameMedia: async (handle) =>
        (await call('native.media.name', { handle }, mediaNameResultSchema)).name,
      readMediaSkipped: () => call('native.media.skipped', {}, mediaSkippedResultSchema),
      startAudio: (sampleRate) =>
        call('native.audio.start', { sampleRate }, audioStartResultSchema),
      readAudio: (maxBytes) => call('native.audio.read', { maxBytes }, audioReadResultSchema),
      stopAudio: () => call('native.audio.stop', {}, audioStopResultSchema),
      canOpenPdf: has('native.pdf.view'),
      openPdf: async (params) => {
        await call('native.pdf.view', { action: 'open', ...params }, pdfViewResultSchema)
      },
      cancelPdf: async () => {
        await call('native.pdf.view', { action: 'cancel' }, pdfViewResultSchema)
      },
      canOpenDocuments: has('native.document.view'),
      openDocument: async (params) => {
        await call('native.document.view', { action: 'open', ...params }, documentViewResultSchema)
      },
      cancelDocument: async () => {
        await call('native.document.view', { action: 'cancel' }, documentViewResultSchema)
      },
      canShareFiles: has('native.file.share'),
      shareFile: async (params) => {
        await call('native.file.share', { action: 'open', ...params }, fileShareResultSchema)
      },
      cancelFileShare: async () => {
        await call('native.file.share', { action: 'cancel' }, fileShareResultSchema)
      },
      canSaveVideos: has('native.video.save'),
      saveVideo: async (params) => {
        await call('native.video.save', { action: 'open', ...params }, videoSaveResultSchema)
      },
      cancelVideoSave: async () => {
        await call('native.video.save', { action: 'cancel' }, videoSaveResultSchema)
      },
      canActOnImages: has('native.image.act'),
      stageImage: async (offset, base64) => {
        await call('native.image.act', { action: 'stage', offset, base64 }, imageResultSchema)
      },
      runImageAction: async (params) => {
        await call('native.image.act', { action: 'run', ...params }, imageResultSchema)
      },
      canOpenLocalBrowser: has('native.browser.local'),
      openLocalBrowser: async (params) => {
        await call('native.browser.local', params, browserLocalResultSchema)
      },
      canPlaceLocalBrowser: has('native.browser.view'),
      placeLocalBrowser: (params) =>
        call('native.browser.view', { action: 'show', ...params }, browserViewResultSchema),
      moveLocalBrowser: async (id, frame) => {
        await call('native.browser.view', { action: 'move', id, frame }, browserViewResultSchema)
      },
      removeLocalBrowser: async (id) => {
        await call('native.browser.view', { action: 'hide', id }, browserViewResultSchema)
      },
      adoptLocalBrowserUrl: async (id, url) => {
        await call('native.browser.view', { action: 'adopt', id, url }, browserViewResultSchema)
      },
      canRecognizeSpeech: has(BRIDGE_SPEECH_VERB),
      speechStatus: (locale) =>
        call(BRIDGE_SPEECH_VERB, { action: 'status', locale }, speechStatusResultSchema),
      speechStart: (locale) =>
        call(BRIDGE_SPEECH_VERB, { action: 'start', locale }, speechStartResultSchema),
      speechRead: () => call(BRIDGE_SPEECH_VERB, { action: 'read' }, speechReadResultSchema),
      speechFinish: () => call(BRIDGE_SPEECH_VERB, { action: 'finish' }, speechFinishResultSchema),
      speechCancel: async () => {
        await call(BRIDGE_SPEECH_VERB, { action: 'cancel' }, speechCancelResultSchema)
      },
      canAnnounce: has('native.a11y.announce'),
      announce: async (message) =>
        (await call('native.a11y.announce', { message }, a11yAnnounceResultSchema)).announced
    }
  }, [client])
}
