import * as z from 'zod'
import { salvagedOptional, salvagingArray } from '#shared/validation/zod-salvage'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { BRIDGE_MAX_HOST_FIELD_CHARS, BRIDGE_MAX_ROUTE_PARAM_CHARS } from '../protocol/bridge-caps'
import { BridgeAppSettingsSchema } from './bridge-app-settings'
import { DICTATION_ENGINE_PREFERENCES } from '../native-capabilities/bridge-speech-verbs'
import { BRIDGE_STORE_MAX_KEYS } from '../native-capabilities/bridge-store-verb'
import { ThreadPutAsideNoticeSchema } from '../page-lifecycle/bridge-thread-put-aside'
import { BridgeInitHostSchema } from '../protocol/bridge-init-host'

export { BRIDGE_APP_PAGE_GRANT, BRIDGE_APP_VERB } from './bridge-app-page-names'

const hostIdSchema = z.string().min(1).max(BRIDGE_MAX_HOST_FIELD_CHARS)

// No credential, key or relay address: the page only needs to know they exist to word a row.
export const BridgeAppComputerSchema = BridgeInitHostSchema.extend({
  credentialStatus: z.enum(['ready', 'temporarily-unavailable', 'missing']).catch('missing'),
  hasRelay: z.boolean().catch(false),
  /** The phone's sign-in opened it, so that pairs it again rather than a code. */
  openedByAccount: z.boolean().catch(false),
  /** False for one on the account, which would only be listed again. */
  removable: z.boolean().catch(true)
})
export type BridgeAppComputer = z.infer<typeof BridgeAppComputerSchema>

const sentNameSchema = z.string().max(BRIDGE_MAX_HOST_FIELD_CHARS)
// A workspace being made, or made, from the app's launcher.
const sentWorkspaceSchema = z.object({
  id: z.number().int(),
  hostId: hostIdSchema,
  project: sentNameSchema,
  executionHost: z
    .union([
      z.literal(LOCAL_EXECUTION_HOST_ID),
      z.templateLiteral(['ssh:', z.string()]),
      z.templateLiteral(['runtime:', z.string()])
    ])
    .optional(),
  computer: sentNameSchema.optional(),
  task: sentNameSchema.optional(),
  thread: z.literal(true).optional(),
  leaving: z.literal(true).optional(),
  state: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('creating') }),
    z.object({
      kind: z.literal('ready'),
      worktreeId: sentNameSchema,
      name: sentNameSchema,
      warning: sentNameSchema.optional(),
      paneKey: sentNameSchema.optional(),
      expectedPeerFingerprint: sentNameSchema.optional()
    }),
    z.object({ kind: z.literal('failed'), message: sentNameSchema, uncertain: z.boolean() })
  ])
})

/** The app facts an app page draws from. Sent again on every change, over the document's `init`. */
export const BridgeAppFactsSchema = z.object({
  /** False while another screen covers this one, which stays mounted under it. */
  focused: z.boolean().catch(true),
  /** Null until the paired list could be read, which is not the same as none paired. */
  computers: salvagingArray(BridgeAppComputerSchema).nullable(),
  /** Computers the user disconnected by hand; a list never dials these. */
  disconnected: z.array(hostIdSchema).catch([]),
  /** An app release to offer; null when there is none or it was dismissed. */
  update: salvagedOptional('update', z.object({ version: z.string().min(1).max(64) })).optional(),
  settings: BridgeAppSettingsSchema.optional().catch(undefined),
  /** Goes up each time the app comes back to the foreground, where the user may have changed the phone's settings. */
  returns: z.number().int().nonnegative().catch(0),
  /** Where the user tapped the picture this launch opened with, in the page's px. */
  launchTap: salvagedOptional('launchTap', z.object({ x: z.number(), y: z.number() })).optional(),
  sentWorkspaces: salvagingArray(sentWorkspaceSchema).optional(),
  /** The tab another screen went back to Home for. */
  homeTab: salvagedOptional(
    'homeTab',
    z.object({ tab: z.string().min(1).max(64), at: z.number() })
  ).optional(),
  /** What was last put away in a session, for the Home it goes back to. */
  putAside: salvagedOptional('putAside', ThreadPutAsideNoticeSchema).optional()
})
export type BridgeAppFacts = z.infer<typeof BridgeAppFactsSchema>

export const NO_APP_FACTS: BridgeAppFacts = {
  focused: true,
  computers: null,
  disconnected: [],
  returns: 0
}

const versionSchema = z.string().min(1).max(64)
const runSchema = z.string().min(1).max(64)
const speechLocaleSchema = z.string().min(1).max(35)
const notificationDeliverySchema = z.strictObject({
  onlyWhenDesktopAway: z.boolean(),
  onlyWhenAgentNeedsInput: z.boolean(),
  sound: z.boolean(),
  suppressWhileViewing: z.boolean()
})

export const appActParamsSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('reconnect'), hostId: hostIdSchema }),
  z.strictObject({ action: z.literal('disconnect'), hostId: hostIdSchema }),
  z.strictObject({ action: z.literal('remove'), hostId: hostIdSchema }),
  z.strictObject({ action: z.literal('reread-computers') }),
  z.strictObject({ action: z.literal('pair-with-code'), code: z.string().min(1).max(8192) }),
  z.strictObject({ action: z.literal('home-tab'), tab: z.string().min(1).max(32) }),
  // `version` is the one the user saw; the app may have found a newer one since.
  z.strictObject({ action: z.literal('open-update'), version: versionSchema.optional() }),
  z.strictObject({ action: z.literal('dismiss-update'), version: versionSchema }),
  z.strictObject({ action: z.literal('check-update') }),
  z.strictObject({ action: z.literal('dismiss-sent-workspace'), id: z.number().int() }),
  // The page showed `putAside`, so no other screen shows it again.
  z.strictObject({ action: z.literal('put-aside-shown'), expect: z.string() }),
  // Home went to the tab `homeTab` asked for, so a page that restarts doesn't go there again.
  z.strictObject({ action: z.literal('home-tab-shown'), at: z.number() }),
  z.strictObject({
    action: z.literal('set-appearance'),
    value: z.enum(['system', 'light', 'dark'])
  }),
  z.strictObject({ action: z.literal('set-language'), value: z.string().min(1).max(16) }),
  z.strictObject({ action: z.literal('retry-credential-cleanup') }),
  // Only apps up to 0.0.89 act on it; later ones always go back from the edge alone.
  z.strictObject({ action: z.literal('back-from-edge-only'), on: z.boolean() }),
  z.strictObject({ action: z.literal('notification-permission'), request: z.boolean() }),
  z.strictObject({
    action: z.literal('notification-preference'),
    enabled: z.boolean().optional()
  }),
  z.strictObject({
    action: z.literal('notification-delivery'),
    value: notificationDeliverySchema.optional()
  }),
  // `run` lets a screen stop only the test it started.
  z.strictObject({ action: z.literal('notification-test'), run: runSchema }),
  z.strictObject({ action: z.literal('stop-notification-test'), run: runSchema }),
  z.strictObject({ action: z.literal('renew-computer'), hostId: hostIdSchema }),
  // Rows kept for a computer this page has no bridge to.
  z.strictObject({
    action: z.literal('read-stored-rows'),
    hostId: hostIdSchema,
    keys: z.array(z.string()).max(BRIDGE_STORE_MAX_KEYS)
  }),
  z.strictObject({ action: z.literal('open-system-settings') }),
  z.strictObject({ action: z.literal('phone-speech'), locale: speechLocaleSchema }),
  z.strictObject({ action: z.literal('phone-speech-download'), locale: speechLocaleSchema }),
  z.strictObject({
    action: z.literal('speech-preference'),
    value: z.enum(DICTATION_ENGINE_PREFERENCES).optional()
  }),
  z.strictObject({ action: z.literal('speech-language'), value: z.string().max(35).optional() }),
  // About's hidden crash test, for checking that crash reports arrive.
  z.strictObject({ action: z.literal('crash-test'), part: z.enum(['app', 'native']) }),
  // The app is leaving the foreground with Home as a launch would open it.
  z.strictObject({ action: z.literal('keep-launch-picture') }),
  // Real rows have replaced the stand-ins, so a picture of them may go.
  z.strictObject({ action: z.literal('home-filled') }),
  // One of a paired computer's screens, on the app's own stack.
  z.strictObject({
    action: z.literal('open-computer-screen'),
    hostId: hostIdSchema,
    name: z.string().regex(/^\[hostId\](\/[\w.[\]-]+)+$/),
    params: z.record(z.string(), z.string().max(BRIDGE_MAX_ROUTE_PARAM_CHARS)),
    inHostDocument: z.boolean()
  })
])
export type BridgeAppAction = z.infer<typeof appActParamsSchema>
/** `value` answers an action that reads something. */
export const appActResultSchema = z.object({ done: z.boolean(), value: z.json().optional() })
export type BridgeAppActResult = z.infer<typeof appActResultSchema>
