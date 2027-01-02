import { z } from 'zod'

// Parse native load events; caller owns recovery, view never reloads/retries.
// generation-unreadable: delete host cache and download once. document-load-failed: remount once without deletion; Try again downloads fresh. render-process-gone: remount once without deletion (reclaimed losses do not spend it); memory pressure/provider updates look like bad bundles.
export const MOBILE_WEB_SHELL_FAILURE_REASONS = [
  /** The generation directory has no readable manifest, or declares an asset we refuse to map. */
  'generation-unreadable',
  /** A fence we could not install, so nothing was loaded. Terminal. */
  'isolation-unavailable',
  /** The engine can run a newer page. Recheck the desktop before showing its update prompt. */
  'page-too-old',
  /** The main frame failed to load, or its response was refused. */
  'document-load-failed',
  /** The WebView content process died. */
  'render-process-gone'
] as const

export type MobileWebShellFailureReason = (typeof MOBILE_WEB_SHELL_FAILURE_REASONS)[number]

export type MobileWebShellLoadState =
  | { state: 'loading' }
  | { state: 'ready' }
  // reclaimed: the OS took the renderer while Orca was off screen or for memory (Android didCrash false), not the page failing.
  // offScreen: Orca wasn't in front, so nothing the user was looking at caused it.
  | { state: 'failed'; reason: MobileWebShellFailureReason; reclaimed?: true; offScreen?: true }

// Check own properties: Zod shape reads would otherwise accept inherited reason as a native event.
const loadStatePayloadSchema = z.object({
  state: z.string(),
  reason: z.string().optional(),
  background: z.boolean().optional(),
  crashed: z.boolean().optional()
})

export type MobileWebShellLoadStatePayload = z.infer<typeof loadStatePayloadSchema>

function isFailureReason(value: string | undefined): value is MobileWebShellFailureReason {
  return MOBILE_WEB_SHELL_FAILURE_REASONS.some((reason) => reason === value)
}

function ownEnumerableFields(payload: unknown): Record<string, unknown> | null {
  if (typeof payload !== 'object' || payload === null) {
    return null
  }
  return Object.fromEntries(Object.entries(payload))
}

/** Answers null for anything it does not recognise; a caller drops those rather than guessing. */
export function parseMobileWebShellLoadState(payload: unknown): MobileWebShellLoadState | null {
  const fields = ownEnumerableFields(payload)
  if (fields === null) {
    return null
  }
  const parsed = loadStatePayloadSchema.safeParse(fields)
  if (!parsed.success) {
    return null
  }
  const { state, reason, background, crashed } = parsed.data
  if (state === 'loading' || state === 'ready') {
    return { state }
  }
  if (state !== 'failed') {
    return null
  }
  if (!isFailureReason(reason)) {
    return null
  }
  return reason === 'render-process-gone' && (background === true || crashed === false)
    ? { state: 'failed', reason, reclaimed: true, ...(background ? { offScreen: true } : {}) }
    : { state: 'failed', reason }
}
