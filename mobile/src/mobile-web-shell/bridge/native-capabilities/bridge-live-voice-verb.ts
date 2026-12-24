import * as z from 'zod'

export const BRIDGE_LIVE_VOICE_VERB = 'native.voice.act'

const callId = z.string().uuid()
const sdp = z.string().max(65_536).startsWith('v=0')

export const liveVoiceParamsSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('support') }),
  z.strictObject({ action: z.literal('prepare'), callId }),
  z.strictObject({ action: z.literal('answer'), callId, sdp }),
  z.strictObject({ action: z.literal('captureFrame'), callId }),
  z.strictObject({ action: z.literal('cameraSettings'), callId }),
  z.strictObject({ action: z.literal('read'), callId }),
  z.strictObject({ action: z.literal('speaker'), callId, enabled: z.boolean() }),
  z.strictObject({ action: z.literal('stop'), callId }),
  // New actions only: shells without the floating preview reject them, and older pages never ask.
  z.strictObject({ action: z.literal('previewProbe'), callId }),
  z.strictObject({
    action: z.literal('previewOpen'),
    callId,
    labels: z.strictObject({
      snap: z.string(),
      flip: z.string(),
      close: z.string(),
      move: z.string()
    })
  }),
  z.strictObject({
    action: z.literal('previewSync'),
    callId,
    status: z.string(),
    canSnap: z.boolean(),
    // Highest snap the page has taken; native redelivers until then and ignores taps meanwhile.
    ack: z.number().int().min(0),
    // Points at the bottom of the screen the preview must not cover.
    keepClear: z.number().min(0)
  }),
  z.strictObject({ action: z.literal('previewClose'), callId }),
  z.strictObject({ action: z.literal('explain'), callId })
])

export const liveVoiceResultSchema = z.strictObject({
  state: z.enum([
    'idle',
    'pending',
    'live',
    'unsupported',
    'busy',
    'cancelled',
    'microphoneDenied',
    'wrongModel',
    'interrupted',
    'disconnected',
    'connect',
    'audio'
  ]),
  sdp: sdp.optional(),
  /** Only in reply to `explain`: why the call ended. */
  detail: z
    .string()
    .regex(/^[\w-]{1,60}$/)
    .optional(),
  camera: z.boolean().optional(),
  preview: z
    .strictObject({
      open: z.boolean(),
      error: z.enum(['denied', 'error']).optional(),
      snap: z
        .strictObject({
          seq: z.number().int().positive(),
          jpeg: z.string().max(512000).startsWith('/9j/')
        })
        .optional()
    })
    .optional(),
  capture: z
    .union([
      z.string().max(512000).startsWith('/9j/'),
      z.enum(['cancel', 'denied', 'error', 'timeout'])
    ])
    .optional()
})

export type LiveVoiceBridgeParams = z.infer<typeof liveVoiceParamsSchema>
export type LiveVoiceBridgeResult = z.infer<typeof liveVoiceResultSchema>
export type LiveVoiceState = LiveVoiceBridgeResult['state']

export function hasLiveAudio(state: LiveVoiceState): boolean {
  return state === 'live'
}

export const liveVoiceVerbSpec = { params: liveVoiceParamsSchema, result: liveVoiceResultSchema }
