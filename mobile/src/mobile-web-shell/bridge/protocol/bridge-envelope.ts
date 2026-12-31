import * as z from 'zod'
import { salvagedOptional } from '#shared/validation/zod-salvage'
import { BridgeInitHostSchema } from './bridge-init-host'
import { BRIDGE_APP_INACTIVE_FRAME } from '../page-lifecycle/bridge-app-inactive'
import { BRIDGE_APP_RESUMED_FRAME } from '../page-lifecycle/bridge-app-resumed'
import { BRIDGE_CONNECTOR_RETURN_FRAME_FIELDS } from '../page-lifecycle/bridge-connector-return'
import { SUPPORTED_UI_LOCALES } from '#shared/i18n/ui-locale'
import { RpcEnvelopeFieldsSchema } from '../../../transport/rpc/rpc-envelope-fields'
import { isRpcResponse } from '#shared/remote-runtime/rpc/rpc-response-shape'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import { BridgeConnectionSnapshotSchema } from './bridge-connection-snapshot'
import { BridgeAppFactsSchema } from '../app-page/bridge-app-page'
import { BridgeErrorCaptureSchema } from './bridge-error-capture'
import { BridgeInitRouteSchema } from './bridge-init-route'
import { BridgePageRouteGrantsSchema } from './bridge-page-route-grants'
import { BridgeSafeAreaInsetsSchema } from '../page-geometry/bridge-safe-area-insets'
import {
  BridgeKeyboardInsetSchema,
  BridgeKeyboardMotionMsSchema,
  BridgeKeyboardMoveSchema
} from '../page-geometry/bridge-keyboard-inset'
import { BridgePageGeometrySchema } from '../page-geometry/bridge-page-geometry'
import { BridgeFoldDivisionSchema } from '../page-geometry/bridge-fold-division'
import { BridgeNotifySchema } from './bridge-notify-envelope'
import { BRIDGE_BACK_FRAME } from '../page-lifecycle/bridge-page-back'
import {
  BRIDGE_TERMINAL_KEY_FRAME,
  BridgeTerminalKeyIdSchema,
  BridgeTerminalKeyRailSchema
} from '../native-capabilities/bridge-terminal-key'
import { BRIDGE_BACK_SWIPE_FRAME_FIELDS } from '../native-capabilities/bridge-back-swipe'
import { BRIDGE_ID_PATTERN, idSchema, methodSchema, versionSchema } from './bridge-frame-fields'
import { tryReadBinaryEventMessage } from './bridge-binary-event-reader'

import {
  isPageStorageKey,
  PAGE_STORAGE_MAX_ENTRIES,
  PAGE_STORAGE_MAX_KEY_CHARS,
  PAGE_STORAGE_MAX_VALUE_CHARS
} from '../../page-storage/page-storage-keys'
import {
  BRIDGE_MAX_PAGE_ROUTES,
  BRIDGE_MAX_REPLY_PARTS,
  BRIDGE_MAX_ROUTE_PATHNAME_CHARS,
  parseBridgeMessage,
  type BridgeDirection,
  type BridgeRead
} from './bridge-caps'

export type { BridgeInitHost } from './bridge-init-host'

const BRIDGE_BINARY_FORMATS = ['jpeg', 'png'] as const

const BridgeGrantsSchema = z.object({
  rpc: z.object({
    maxPendingRequests: z.number().int().positive(),
    maxSubscriptions: z.number().int().positive()
  }),
  native: z.array(z.string().min(1).max(64))
})

export type BridgeGrants = z.infer<typeof BridgeGrantsSchema>

// The app's resolved light/dark scheme, so the page paints the same palette as the native chrome around it.
const BridgeColorSchemeSchema = z.enum(['light', 'dark'])

export type BridgeColorScheme = z.infer<typeof BridgeColorSchemeSchema>

// The app's resolved UI language, so page chrome matches the native chrome and the in-app override.
const BridgeUiLocaleSchema = z.enum(SUPPORTED_UI_LOCALES)

export type BridgeUiLocale = z.infer<typeof BridgeUiLocaleSchema>

const BridgeInitStorageSchema = z
  .record(
    z.string().min(1).max(PAGE_STORAGE_MAX_KEY_CHARS).refine(isPageStorageKey),
    z.string().max(PAGE_STORAGE_MAX_VALUE_CHARS)
  )
  .refine((entries) => Object.keys(entries).length <= PAGE_STORAGE_MAX_ENTRIES)

const BridgeSendRequestOptionsSchema = z.object({
  timeoutMs: z.number().int().positive().optional(),
  responseTimeoutMs: z.number().int().positive().optional(),
  budgetSpansConnect: z.boolean().optional(),
  failWhenDisconnected: z.boolean().optional()
})

// Reuse native isRpcResponse and preserve failures as data, including _meta/error.data and new fields; a narrower bridge reader would reject replies native clients accept.
export const BridgeReplyPayloadSchema = z.custom<RpcResponse>(isRpcResponse)

// Keep screencast metadata loose for newer host fields; z.number accepts the same finite-number values as the host type.
const screencastMetadataSchema = z.looseObject({
  offsetTop: z.number().optional(),
  pageScaleFactor: z.number().optional(),
  deviceWidth: z.number().optional(),
  deviceHeight: z.number().optional(),
  imageWidth: z.number().optional(),
  imageHeight: z.number().optional(),
  scrollOffsetX: z.number().optional(),
  scrollOffsetY: z.number().optional(),
  timestamp: z.number().optional()
})

const replyPartSchema = z.object({
  i: z
    .number()
    .int()
    .nonnegative()
    .max(BRIDGE_MAX_REPLY_PARTS - 1),
  of: z.number().int().positive().max(BRIDGE_MAX_REPLY_PARTS)
})

const BridgeClientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    v: versionSchema,
    type: z.literal('ready'),
    // Negotiated keys this page's `init` reader accepts. A malformed list reads as none, so the
    // page gets the legacy keys rather than no session.
    storageKeys: z
      .array(z.string().min(1).max(PAGE_STORAGE_MAX_KEY_CHARS))
      .max(PAGE_STORAGE_MAX_ENTRIES)
      .optional()
      .catch(undefined),
    // Pages that read `connectionPath` frames say so; older pages never receive one.
    connectionPathFrames: z.literal(true).optional().catch(undefined),
    // Pages that read `appInactive` frames say so; older pages never receive one.
    appInactiveFrames: z.literal(true).optional().catch(undefined),
    // Pages that read `appResumed` frames, and answer each with `swapSafe`, say so.
    appResumedFrames: z.literal(true).optional().catch(undefined),
    botItemLinks: z.literal(true).optional().catch(undefined),
    // Pages that scope /h/[hostId]/group/[groupId] by executionHost say so; older pages would run on the paired desktop.
    relayedGroupRooms: z.literal(true).optional().catch(undefined),
    workspacePeerRoutes: z.literal(true).optional().catch(undefined),
    // Pages that read `connectorReturn` frames say so; older pages never receive one.
    connectorReturnFrames: z.literal(true).optional().catch(undefined)
  }),
  z.object({
    v: versionSchema,
    type: z.literal('request'),
    id: idSchema,
    method: methodSchema,
    params: z.unknown().optional(),
    options: BridgeSendRequestOptionsSchema.optional(),
    envelope: RpcEnvelopeFieldsSchema.optional()
  }),
  z.object({
    v: versionSchema,
    type: z.literal('subscribe'),
    id: idSchema,
    method: methodSchema,
    params: z.unknown(),
    wantsBinary: z.boolean().optional(),
    envelope: RpcEnvelopeFieldsSchema.optional()
  }),
  z.object({
    v: versionSchema,
    type: z.literal('cancel'),
    id: idSchema,
    target: z.enum(['request', 'subscription'])
  }),
  z.object({
    v: versionSchema,
    type: z.literal('ack'),
    id: idSchema,
    seq: z.number().int().nonnegative()
  }),
  BridgeNotifySchema,
  z.object({ v: versionSchema, type: z.literal('close') })
])

export type BridgeClientMessage = z.infer<typeof BridgeClientMessageSchema>

// reply/event each have multiple shapes under type, so use a union rather than a discriminator; try hot frames first.
const BridgeHostMessageSchema = z.union([
  z.object({
    v: versionSchema,
    type: z.literal('event'),
    id: idSchema,
    seq: z.number().int().nonnegative(),
    payload: z.unknown()
  }),
  z.object({
    v: versionSchema,
    type: z.literal('event'),
    id: idSchema,
    seq: z.number().int().nonnegative(),
    // Carry decoded-frame metadata alongside base64. Keep bridge seq separate from screencast frameSeq: only the former drives backpressure.
    binary: z.object({
      b64: z.string(),
      format: z.enum(BRIDGE_BINARY_FORMATS),
      frameSeq: z.number().int().nonnegative(),
      metadata: screencastMetadataSchema
    })
  }),
  z.object({
    v: versionSchema,
    type: z.literal('reply'),
    id: idSchema,
    payload: BridgeReplyPayloadSchema
  }),
  z.object({
    v: versionSchema,
    type: z.literal('reply'),
    id: idSchema,
    part: replyPartSchema,
    chunk: z.string()
  }),
  z.object({
    v: versionSchema,
    type: z.literal('state'),
    connection: BridgeConnectionSnapshotSchema
  }),
  // The same snapshot after a path-only change; unlike `state`, it is not a connection transition.
  z.object({
    v: versionSchema,
    type: z.literal('connectionPath'),
    connection: BridgeConnectionSnapshotSchema
  }),
  // Back names no destination; only the native stack knows what screen lies beneath.
  z.object({ v: versionSchema, type: z.literal(BRIDGE_BACK_FRAME) }),
  // Native booted this page ahead of its screen and keeps its ready for the screen that adopts it.
  // `pathname` is the screen it waits for, when only one can open it.
  z.object({
    v: versionSchema,
    type: z.literal('parked'),
    pathname: z.string().optional().catch(undefined)
  }),
  // The app is leaving the foreground: save what a hide would save (bridge-app-inactive.ts).
  z.object({ v: versionSchema, type: z.literal(BRIDGE_APP_INACTIVE_FRAME) }),
  // The app came back from the background: answer whether a reload now is safe (bridge-app-resumed.ts).
  z.object({
    v: versionSchema,
    type: z.literal(BRIDGE_APP_RESUMED_FRAME),
    round: z.number().int().nonnegative(),
    // A newer build waits on this round's answers: only then does a safe answer owe a retraction.
    reloading: z.literal(true).optional()
  }),
  // One "Open Orca" connector return link forwarded from the native app to the claiming document.
  z.object({ v: versionSchema, ...BRIDGE_CONNECTOR_RETURN_FRAME_FIELDS }),
  // A step of the left-edge swipe. Sent only to a page granted it, which follows it and goes Back itself.
  z.object({ v: versionSchema, ...BRIDGE_BACK_SWIPE_FRAME_FIELDS }),
  // One press on the shell's key rail. Sent only to a page granted the rail, which knows the frame.
  z.object({
    v: versionSchema,
    type: z.literal(BRIDGE_TERMINAL_KEY_FRAME),
    key: BridgeTerminalKeyIdSchema,
    inputOwner: z.string().min(1).max(128).optional()
  }),
  z.object({
    v: versionSchema,
    type: z.literal('end'),
    id: idSchema,
    reason: z.enum(['unsubscribed', 'closed', 'overflow'])
  }),
  z.object({
    v: versionSchema,
    type: z.literal('error'),
    id: idSchema,
    error: BridgeErrorCaptureSchema
  }),
  z.object({
    v: versionSchema,
    type: z.literal('init'),
    sessionId: z.string().min(1),
    buildId: z.string().min(1),
    connection: BridgeConnectionSnapshotSchema,
    grants: BridgeGrantsSchema,
    route: BridgeInitRouteSchema.optional(),
    safeAreaInsets: BridgeSafeAreaInsetsSchema.optional(),
    keyboardInset: BridgeKeyboardInsetSchema.optional(),
    keyboardMotionMs: salvagedOptional('keyboardMotionMs', BridgeKeyboardMotionMsSchema).optional(),
    keyboardMove: salvagedOptional('keyboardMove', BridgeKeyboardMoveSchema).optional(),
    // Older pages strip this key; salvage an unknown future scheme so it cannot invalidate the whole init.
    colorScheme: salvagedOptional('colorScheme', BridgeColorSchemeSchema).optional(),
    /** The phone's text size, for a page whose WebView does not zoom its own text; absent reads as 1. */
    fontScale: salvagedOptional('fontScale', z.number().positive()).optional(),
    /** The fold splitting the page on a partially folded device; absent reads as none. Salvaged so a
     *  value this page cannot read drops the field, not `init`. */
    pageGeometry: salvagedOptional('pageGeometry', BridgePageGeometrySchema).optional(),
    foldDivision: salvagedOptional('foldDivision', BridgeFoldDivisionSchema).optional(),
    /** The keys the shell's rail shows beside this page, which then drops them from its own row.
     *  Absent reads as no rail. */
    terminalKeyRail: salvagedOptional('terminalKeyRail', BridgeTerminalKeyRailSchema).optional(),
    // Older pages strip this key; a locale this page does not ship is salvaged rather than refusing init.
    uiLocale: salvagedOptional('uiLocale', BridgeUiLocaleSchema).optional(),
    host: BridgeInitHostSchema.optional(),
    /** Only an app page gets these; it has no `host`. */
    app: salvagedOptional('app', BridgeAppFactsSchema).optional(),
    // The status the shell's compatibility gate already read; older shells omit it and the page asks.
    // Opaque here: the page's status gate validates it with the reader it already loads.
    hostStatus: salvagedOptional('hostStatus', z.looseObject({})).optional(),
    hostStatusComplete: salvagedOptional('hostStatusComplete', z.boolean()).optional(),
    storage: BridgeInitStorageSchema.optional(),
    scopedAnnotations: salvagedOptional('scopedAnnotations', z.boolean()).optional(),
    chatRecovery: salvagedOptional('chatRecovery', z.boolean()).optional(),
    storageWriteId: z.number().int().nonnegative().optional().catch(undefined),
    refreshTerminalShortcuts: salvagedOptional('refreshTerminalShortcuts', z.boolean()).optional(),
    /**
     * The allowlisted keys the shell holds a value for that `storage` could not carry, because the
     * app's value is over the page's own cap.
     *
     * Advisory, not the enforcement. The shell refuses a write to one of these on its own side
     * too, because a page served from an older desktop bundle ignores this field entirely and
     * would still replace what the device holds; this is the page's fast path, so a write it can
     * refuse locally rejects without a round trip and reaches its caller as `too-large`.
     *
     * Optional and additive: an older shell sends none and an older page ignores it. Bounded by
     * the same count as the storage record, since it names a subset of the same keys.
     */
    storageOversize: z
      .array(z.string().min(1).max(PAGE_STORAGE_MAX_KEY_CHARS).refine(isPageStorageKey))
      .max(PAGE_STORAGE_MAX_ENTRIES)
      .optional(),
    pageRoutes: z
      .array(z.string().min(1).max(BRIDGE_MAX_ROUTE_PATHNAME_CHARS))
      .max(BRIDGE_MAX_PAGE_ROUTES)
      .optional(),
    // Send manifest grant pairs so local hops cannot run targets under insufficient opener grants. Older shells omit/older pages ignore this field; absent pairs retain the older handoff rule.
    pageRouteGrants: BridgePageRouteGrantsSchema.optional(),
    ownsHostArea: salvagedOptional('ownsHostArea', z.boolean()).optional()
  })
])

export type BridgeHostMessage = z.infer<typeof BridgeHostMessageSchema>
export type BridgeReplyMessage = Extract<BridgeHostMessage, { type: 'reply' }>
export type BridgeReplyPayload = z.infer<typeof BridgeReplyPayloadSchema>

// Salvage a refused frame’s id through the same caps to settle only an existing exchange; silently dropping replies would strand requests.
// Raw oversize and malformed JSON yield no id, so only close/replacement settles their exchanges; conforming hosts instead chunk or send bounded errors.
export function readRefusedBridgeFrameId(raw: string): string | null {
  const framed = parseBridgeMessage(raw, 'shell-to-page')
  if (!framed.ok) {
    return null
  }
  const frame = framed.message
  if (typeof frame !== 'object' || frame === null || !('id' in frame)) {
    return null
  }
  const { id } = frame
  return typeof id === 'string' && BRIDGE_ID_PATTERN.test(id) ? id : null
}

export function readBridgeClientMessage(raw: string): BridgeRead<BridgeClientMessage> {
  return readMessage(raw, BridgeClientMessageSchema, 'page-to-shell')
}

export function readBridgeHostMessage(raw: string): BridgeRead<BridgeHostMessage> {
  return readMessage(raw, BridgeHostMessageSchema, 'shell-to-page', tryReadBinaryEventMessage)
}

function readMessage<TMessage>(
  raw: string,
  schema: z.ZodType<TMessage>,
  direction: BridgeDirection,
  fastPath?: (value: unknown) => TMessage | null | undefined
): BridgeRead<TMessage> {
  const framed = parseBridgeMessage(raw, direction)
  if (!framed.ok) {
    return framed
  }
  const fast = fastPath?.(framed.message)
  if (fast !== undefined) {
    return fast ? { ok: true, message: fast } : { ok: false, refusal: 'unrecognised-message' }
  }
  const parsed = schema.safeParse(framed.message)
  return parsed.success
    ? { ok: true, message: parsed.data }
    : { ok: false, refusal: 'unrecognised-message' }
}
