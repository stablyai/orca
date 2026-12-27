import type { WebContents } from 'electron'
import { BrowserError } from '../../browser-error'
import {
  readRecord,
  readString,
  settle,
  type CrossSiteFrameTargets,
  type GuestSessionCdpSender,
  type ProbeWait,
  type Settled
} from './guest-frame-input-sessions'
import { frameOwnerMapping, type FrameMapping, type Point } from './cross-site-frame-geometry'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

// Finds the cross-site frame under a point in one CDP session, for pointer input routing.

const FRAME_OWNER_NODE_NAMES: ReadonlySet<string> = new Set([
  'IFRAME',
  'FRAME',
  'FENCEDFRAME',
  'OBJECT',
  'EMBED'
])

export function frameUnresponsiveError(): BrowserError {
  return new BrowserError(
    'browser_input_target_unavailable',
    'The embedded frame under the pointer is not responding, so the input was not sent.'
  )
}

/** Input sent into a frame that stopped answering would wait on it and hold the page's queue. */
export function assertFrameAnswered(
  outcome: Settled<unknown>['outcome'],
  sessionId: string | undefined
) {
  if (outcome === 'timeout' && sessionId !== undefined) {
    throw frameUnresponsiveError()
  }
}

export function isFrameUnresponsive(error: unknown): boolean {
  return error instanceof BrowserError && error.code === 'browser_input_target_unavailable'
}

// One layout probe per frame session at a time, and one wait of each length on it: a hung frame never
// answers, and CDP can't cancel, so later inputs share the first such wait's outcome.
const pendingLayoutProbes = new Map<
  string,
  { request: Promise<unknown>; outcomes: Partial<Record<ProbeWait, Promise<Settled<unknown>>>> }
>()

function probeLayout(
  webContents: WebContents,
  send: GuestSessionCdpSender,
  sessionId: string | undefined,
  wait: ProbeWait = 'short'
): Promise<Settled<unknown>> {
  const key = `${webContents.id}:${sessionId ?? ''}`
  let probe = pendingLayoutProbes.get(key)
  if (!probe) {
    const request = send('Page.getLayoutMetrics', {}, sessionId)
    const forget = (): void => {
      pendingLayoutProbes.delete(key)
    }
    void request.then(forget, forget)
    probe = { request, outcomes: {} }
    pendingLayoutProbes.set(key, probe)
  }
  const outcome = probe.outcomes[wait] ?? settle(probe.request, wait)
  probe.outcomes[wait] = outcome
  return outcome
}

/** Before input reaches a frame session the route already holds, such as a captured drag's. */
export async function assertFrameResponsive(
  webContents: WebContents,
  send: GuestSessionCdpSender,
  sessionId: string,
  wait: ProbeWait
): Promise<void> {
  assertFrameAnswered((await probeLayout(webContents, send, sessionId, wait)).outcome, sessionId)
}

export async function crossSiteFrameAt(
  webContents: WebContents,
  send: GuestSessionCdpSender,
  sessionId: string | undefined,
  point: Point,
  wait?: ProbeWait
): Promise<{ frameId: string; mapping: FrameMapping; pageScale: number } | null> {
  // getNodeForLocation takes document coordinates, while input is relative to the viewport.
  const metrics = await probeLayout(webContents, send, sessionId, wait)
  assertFrameAnswered(metrics.outcome, sessionId)
  const viewport = readRecord(metrics.outcome === 'ok' ? metrics.value : null, 'cssVisualViewport')
  const pageX = viewport?.pageX
  const pageY = viewport?.pageY
  if (typeof pageX !== 'number' || typeof pageY !== 'number') {
    return null
  }
  const hit = await settle(
    send(
      'DOM.getNodeForLocation',
      // The protocol takes integers; input keeps the exact point.
      {
        x: Math.round(point.x + pageX),
        y: Math.round(point.y + pageY),
        includeUserAgentShadowDOM: true
      },
      sessionId
    ),
    wait
  )
  assertFrameAnswered(hit.outcome, sessionId)
  const backendNodeId =
    hit.outcome === 'ok' && hit.value !== null && typeof hit.value === 'object'
      ? Object.getOwnPropertyDescriptor(hit.value, 'backendNodeId')?.value
      : undefined
  if (typeof backendNodeId !== 'number') {
    return null
  }
  const described = await settle(send('DOM.describeNode', { backendNodeId }, sessionId), wait)
  assertFrameAnswered(described.outcome, sessionId)
  const node = readRecord(described.outcome === 'ok' ? described.value : null, 'node')
  // A document's root element carries its own frame's id too; only an owner names a child frame.
  const frameId = FRAME_OWNER_NODE_NAMES.has(readString(node, 'nodeName') ?? '')
    ? readString(node, 'frameId')
    : null
  if (!frameId) {
    return null
  }
  const { timedOut, mapping } = await frameOwnerMapping(send, sessionId, backendNodeId, wait)
  assertFrameAnswered(timedOut ? 'timeout' : 'ok', sessionId)
  const pageScale = typeof viewport?.scale === 'number' && viewport.scale > 0 ? viewport.scale : 1
  return mapping ? { frameId, mapping, pageScale } : null
}

const hostsFrameByTargets = new WeakMap<CrossSiteFrameTargets, Promise<boolean>>()

function collectFrameIds(tree: Record<string, unknown> | null, ids: Set<string>): void {
  const id = readString(readRecord(tree, 'frame'), 'id')
  if (id) {
    ids.add(id)
  }
  const children = tree?.childFrames
  if (Array.isArray(children)) {
    for (const child of children) {
      collectFrameIds(isPlainRecord(child) ? child : null, ids)
    }
  }
}

/** Whether one of this page's own frames hosts a cross-site frame; the target list spans every page. */
export function pageHostsCrossSiteFrame(
  send: GuestSessionCdpSender,
  crossSite: CrossSiteFrameTargets
): Promise<boolean> {
  let hosts = hostsFrameByTargets.get(crossSite)
  if (!hosts) {
    // Deeper cross-site frames sit inside one hosted by the page's own frames.
    hosts = settle(send('Page.getFrameTree', {})).then((tree) => {
      if (tree.outcome !== 'ok') {
        return true
      }
      const ids = new Set<string>()
      collectFrameIds(readRecord(tree.value, 'frameTree'), ids)
      return [...crossSite.values()].some((parent) => parent !== null && ids.has(parent))
    })
    hostsFrameByTargets.set(crossSite, hosts)
  }
  return hosts
}
