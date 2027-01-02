import * as z from 'zod'
import type { BridgeNativeVerb } from './bridge-native-verbs'

// The shell draws a browser tab in its own web view, with traffic through the host; relayed servers stay streamed.
const browserViewModeSchema = z.enum(['web', 'mobile'])
// Only shells that serve native.browser.view take a layout; older ones refuse params they do not know.
export const browserLocalParamsSchema = z.strictObject({
  worktreeId: z.string().min(1),
  url: z.string().max(8192),
  viewMode: browserViewModeSchema.optional()
})
export const browserLocalResultSchema = z.strictObject({})

export type BridgeBrowserLocalParams = z.infer<typeof browserLocalParamsSchema>

// The pane's place in the page, in the page's CSS pixels; an empty frame keeps the view alive but hidden.
const browserViewFrameSchema = z.strictObject({
  x: z.number().finite().min(-100_000).max(100_000),
  y: z.number().finite().min(-100_000).max(100_000),
  width: z.number().finite().min(0).max(100_000),
  height: z.number().finite().min(0).max(100_000)
})
export type BridgeBrowserViewFrame = z.infer<typeof browserViewFrameSchema>

// The shell draws the tab in a native web view placed over the page's pane. show answers when the view ends,
// so the page learns that the user chose streaming without a shell-to-page message. The id ties move and hide to
// one show: a hide can arrive while its show is still starting.
const browserViewIdSchema = z.string().min(1).max(64)
export const browserViewParamsSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('show'),
    id: browserViewIdSchema,
    worktreeId: z.string().min(1),
    url: z.string().max(8192),
    viewMode: browserViewModeSchema,
    frame: browserViewFrameSchema,
    // The network the user picked on the page; the browser settings decide when absent.
    network: z.enum(['host', 'phone']).optional(),
    // Opens the view full screen, as when the user picks drawing on the phone from a full-screen streamed tab.
    fullScreen: z.boolean().optional()
  }),
  z.strictObject({
    action: z.literal('move'),
    id: browserViewIdSchema,
    frame: browserViewFrameSchema
  }),
  z.strictObject({ action: z.literal('hide'), id: browserViewIdSchema }),
  // The host's first address for a new tab; the shell ignores it once the user has gone somewhere.
  z.strictObject({
    action: z.literal('adopt'),
    id: browserViewIdSchema,
    url: z.string().max(8192)
  })
])
// streamed: the user chose streaming (streamedFullScreen: from full screen, which stays); setting: the browser
// settings stream tabs; replaced: another pane took the view; failed: the tunnel through the host failed.
export const BRIDGE_BROWSER_VIEW_ENDINGS = [
  'streamed',
  'streamedFullScreen',
  'setting',
  'replaced',
  'hidden',
  'failed'
] as const
export const browserViewResultSchema = z.strictObject({
  ended: z.enum(BRIDGE_BROWSER_VIEW_ENDINGS).optional(),
  // The layout and page the user left the view on, which the streamed pane carries on with.
  viewMode: browserViewModeSchema.optional(),
  url: z.string().max(8192).optional()
})

export type BridgeBrowserViewResult = z.infer<typeof browserViewResultSchema>
export type BridgeBrowserViewParams = z.infer<typeof browserViewParamsSchema>
export type BridgeBrowserViewShowParams = Omit<
  Extract<BridgeBrowserViewParams, { action: 'show' }>,
  'action'
>
export type BridgeBrowserViewEnding = (typeof BRIDGE_BROWSER_VIEW_ENDINGS)[number]

// The tunnel runs through the host, so both wait for the connection's verdict (see browserViewWaitsFor).
export const BRIDGE_BROWSER_VERB_SCHEMAS = {
  'native.browser.local': {
    params: browserLocalParamsSchema,
    result: browserLocalResultSchema,
    desktop: true
  },
  'native.browser.view': {
    params: browserViewParamsSchema,
    result: browserViewResultSchema,
    desktop: true
  }
} as const

// While the verdict is closed: a show waits for it, and move, hide and adopt act on the phone, waiting only behind
// their own parked show so it cannot draw after them. A hide still clears a drawn view during a disconnect.
export function browserViewWaitsFor(
  message: { method: string; params?: unknown },
  parked: readonly { method: string; params?: unknown }[]
): boolean {
  const view = viewRequest(message)
  if (view === null || view.action === 'show') {
    return true
  }
  return parked.some((held) => {
    const show = viewRequest(held)
    return show?.action === 'show' && show.id === view.id
  })
}

function viewRequest(message: {
  method: string
  params?: unknown
}): { action: string; id: string } | null {
  if (message.method !== 'native.browser.view') {
    return null
  }
  const parsed = browserViewParamsSchema.safeParse(message.params)
  return parsed.success ? parsed.data : null
}

/** The verbs the shell serves itself once the phone-drawn browser has taken its own. */
export type ShellChainVerb = Exclude<BridgeNativeVerb, (typeof BRIDGE_BROWSER_VERB_NAMES)[number]>
export const BRIDGE_BROWSER_VERB_NAMES = ['native.browser.local', 'native.browser.view'] as const

// Verbs the shell grants every page without a manifest declaration: routes are capped at 16 grants, and these only
// open an in-app view of something the page already shows.
export const BRIDGE_IMPLICIT_NATIVE_VERBS = [
  'native.browser.local',
  'native.browser.view'
] as const satisfies readonly BridgeNativeVerb[]
