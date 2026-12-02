import { webFrameMain, type Session, type WebContents } from 'electron'
import { PROXY_PROBE_URL } from '../../../network/proxy-policy-resolution'

export type LocalBrowserWebRtcPolicy = 'default' | 'disable_non_proxied_udp'

export type TrackedGuestState = {
  appliedPolicy: LocalBrowserWebRtcPolicy | null
  pendingMainFrameUrl: string | null
  pendingSubframeUrls: Map<number, string>
  subframeOverflow: boolean
  lastVerifiedMainUrl: string | null
  lastVerifiedUrls: ReadonlySet<string> | null
  probeGeneration: number
  probing: boolean
  reverifyRequested: boolean
}

export type GuestProbeTarget = {
  mainUrl: string
  urls: string[]
}

export const MAX_PENDING_SUBFRAME_URLS = 32
const MAX_SUBTREE_FRAME_URLS = 64
const MAX_CONCURRENT_PROXY_PROBES = 8

export type ProxyProbeOutcome = 'stale' | 'baseline-proxied' | Map<string, boolean>

async function resolveUrlDirect(sess: Session, url: string): Promise<boolean> {
  try {
    return (await sess.resolveProxy(url)) === 'DIRECT'
  } catch {
    return false
  }
}

export async function probeBaselineAndUrls(
  sess: Session,
  urls: Iterable<string>,
  isStale: () => boolean
): Promise<ProxyProbeOutcome> {
  const baselineDirect = await resolveUrlDirect(sess, PROXY_PROBE_URL)
  if (isStale()) {
    return 'stale'
  }
  if (!baselineDirect) {
    return 'baseline-proxied'
  }
  const results = new Map<string, boolean>([[PROXY_PROBE_URL, true]])
  const urlsToProbe: string[] = []
  for (const url of urls) {
    if (!results.has(url)) {
      results.set(url, false)
      urlsToProbe.push(url)
    }
  }
  let nextIndex = 0
  const workerCount = Math.min(MAX_CONCURRENT_PROXY_PROBES, urlsToProbe.length)
  const runWorker = async (): Promise<void> => {
    while (!isStale()) {
      const index = nextIndex++
      if (index >= urlsToProbe.length) {
        return
      }
      const url = urlsToProbe[index]
      results.set(url, await resolveUrlDirect(sess, url))
    }
  }
  if (workerCount > 0) {
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()))
  }
  return isStale() ? 'stale' : results
}

export function createTrackedGuestState(): TrackedGuestState {
  return {
    appliedPolicy: null,
    pendingMainFrameUrl: null,
    pendingSubframeUrls: new Map(),
    subframeOverflow: false,
    lastVerifiedMainUrl: null,
    lastVerifiedUrls: null,
    probeGeneration: 0,
    probing: false,
    reverifyRequested: false
  }
}

export function normalizeHttpProbeUrl(rawUrl: string | undefined | null): string | null {
  if (!rawUrl) {
    return null
  }
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol === 'https:') {
      // Chromium strips path and query before PAC evaluation for https: URLs.
      return `${parsed.origin}/`
    }
    if (parsed.protocol !== 'http:') {
      return null
    }
    parsed.username = ''
    parsed.password = ''
    parsed.hash = ''
    return parsed.href
  } catch {
    return null
  }
}

export function normalizeSubframeProbeUrl(rawUrl: string | undefined | null): string | null {
  const direct = normalizeHttpProbeUrl(rawUrl)
  if (direct) {
    return direct
  }
  if (!rawUrl || !rawUrl.startsWith('blob:')) {
    return null
  }
  return normalizeHttpProbeUrl(rawUrl.slice('blob:'.length))
}

export function probeUrlsMatch(a: string, b: string): boolean {
  if (a === b) {
    return true
  }
  const normalizedA = normalizeHttpProbeUrl(a)
  return normalizedA !== null && normalizedA === normalizeHttpProbeUrl(b)
}

export function pruneDeadPendingSubframes(guest: WebContents, state: TrackedGuestState): boolean {
  if (state.pendingSubframeUrls.size === 0 || guest.isDestroyed()) {
    return false
  }
  let subtree: readonly Electron.WebFrameMain[] | undefined
  try {
    subtree = guest.mainFrame?.framesInSubtree
  } catch {
    return false
  }
  if (!Array.isArray(subtree)) {
    return false
  }
  const liveNodeIds = new Set<number>()
  for (const frame of subtree) {
    if (frame && !frame.isDestroyed?.() && typeof frame.frameTreeNodeId === 'number') {
      liveNodeIds.add(frame.frameTreeNodeId)
    }
  }
  let removed = false
  for (const nodeId of state.pendingSubframeUrls.keys()) {
    if (!liveNodeIds.has(nodeId)) {
      state.pendingSubframeUrls.delete(nodeId)
      removed = true
    }
  }
  if (state.pendingSubframeUrls.size === 0) {
    state.subframeOverflow = false
  }
  return removed
}

export function clearPendingSubframe(
  guest: WebContents,
  state: TrackedGuestState,
  frameProcessId: number,
  frameRoutingId: number
): { clearedUrl: string | undefined; prunedDead: boolean } {
  const nodeId = webFrameMain?.fromId?.(frameProcessId, frameRoutingId)?.frameTreeNodeId
  let clearedUrl: string | undefined
  if (typeof nodeId === 'number') {
    clearedUrl = state.pendingSubframeUrls.get(nodeId)
    state.pendingSubframeUrls.delete(nodeId)
  }
  const prunedDead = pruneDeadPendingSubframes(guest, state)
  if (state.pendingSubframeUrls.size === 0) {
    state.subframeOverflow = false
  }
  return { clearedUrl, prunedDead }
}

export function collectGuestProbeTarget(
  guest: WebContents,
  state: TrackedGuestState
): GuestProbeTarget | null {
  if (guest.isDestroyed()) {
    return null
  }
  pruneDeadPendingSubframes(guest, state)
  if (state.subframeOverflow) {
    return null
  }
  const urls = new Set<string>()
  const mainUrl = normalizeHttpProbeUrl(state.pendingMainFrameUrl ?? guest.getURL())
  if (!mainUrl) {
    return null
  }
  urls.add(mainUrl)
  if (state.pendingMainFrameUrl !== null) {
    // Keep the still-committed document covered until commit so a proxied page cannot leak during unload.
    const committedRaw = guest.getURL()
    if (committedRaw && committedRaw !== 'about:blank') {
      const committedUrl = normalizeHttpProbeUrl(committedRaw)
      if (!committedUrl) {
        return null
      }
      urls.add(committedUrl)
    }
  }
  for (const pendingSubframeUrl of state.pendingSubframeUrls.values()) {
    urls.add(pendingSubframeUrl)
  }
  try {
    const mainFrame = guest.mainFrame
    const subtree = mainFrame?.framesInSubtree
    if (Array.isArray(subtree)) {
      for (const frame of subtree) {
        if (!frame || frame.isDestroyed?.()) {
          continue
        }
        if (frame === mainFrame) {
          if (frame.url && frame.url !== 'about:blank') {
            const frameMainUrl = normalizeHttpProbeUrl(frame.url)
            if (frameMainUrl) {
              urls.add(frameMainUrl)
            } else if (state.pendingMainFrameUrl === null) {
              return null
            }
          }
          continue
        }
        const subframeUrl = normalizeSubframeProbeUrl(frame.url)
        if (subframeUrl) {
          urls.add(subframeUrl)
        }
        if (urls.size > MAX_SUBTREE_FRAME_URLS) {
          return null
        }
      }
    }
  } catch {
    return null
  }
  if (urls.size > MAX_SUBTREE_FRAME_URLS) {
    return null
  }
  return { mainUrl, urls: [...urls] }
}

export function collectSessionProbeSnapshots(guests: Map<WebContents, TrackedGuestState>): {
  snapshots: Map<WebContents, { target: GuestProbeTarget | null; guestGen: number }>
  uniqueUrls: Set<string>
} {
  const snapshots = new Map<WebContents, { target: GuestProbeTarget | null; guestGen: number }>()
  const uniqueUrls = new Set<string>()
  for (const [guest, state] of guests) {
    if (guest.isDestroyed()) {
      guests.delete(guest)
      continue
    }
    const target = collectGuestProbeTarget(guest, state)
    snapshots.set(guest, { target, guestGen: state.probeGeneration })
    for (const url of target?.urls ?? []) {
      uniqueUrls.add(url)
    }
  }
  return { snapshots, uniqueUrls }
}

export function applyGuestWebRtcPolicy(
  guest: WebContents,
  state: TrackedGuestState,
  policy: LocalBrowserWebRtcPolicy
): void {
  if (guest.isDestroyed() || state.appliedPolicy === policy) {
    return
  }
  try {
    guest.setWebRTCIPHandlingPolicy(policy)
    state.appliedPolicy = policy
  } catch {
    state.appliedPolicy = null
    if (policy === 'disable_non_proxied_udp' && !guest.isDestroyed()) {
      try {
        guest.close()
      } catch {}
    }
  }
}

export function fenceTrackedGuest(guest: WebContents, state: TrackedGuestState): void {
  state.lastVerifiedMainUrl = null
  state.lastVerifiedUrls = null
  applyGuestWebRtcPolicy(guest, state, 'disable_non_proxied_udp')
}

export function applyVerifiedGuestTarget(
  guest: WebContents,
  state: TrackedGuestState,
  target: GuestProbeTarget | null | undefined,
  urlDirectness: ReadonlyMap<string, boolean>,
  sessionStillDirect: boolean
): void {
  const guestDirect =
    sessionStillDirect &&
    target !== undefined &&
    target !== null &&
    target.urls.length > 0 &&
    target.urls.every((url) => urlDirectness.get(url) === true)
  if (guestDirect) {
    state.lastVerifiedMainUrl = target.mainUrl
    state.lastVerifiedUrls = new Set(target.urls)
    applyGuestWebRtcPolicy(guest, state, 'default')
  } else {
    fenceTrackedGuest(guest, state)
  }
}
