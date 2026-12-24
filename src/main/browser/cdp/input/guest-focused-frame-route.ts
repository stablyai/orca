import type { WebContents } from 'electron'
import {
  isCrossSiteFrameTarget,
  forgetFrameSession,
  frameSessionFor,
  readRecord,
  readString,
  settle,
  type GuestSessionCdpSender
} from './guest-frame-input-sessions'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

// Cross-site frames need their own CDP session; widget input only reaches the guest renderer.

export type FocusedFrameRoute =
  // The renderer still validates the editable target when committing text.
  | {
      kind: 'widget'
      hasFocusedLocalFrame: boolean
      contextId?: number
      /** The probe failed, so where the focus is was never read. */
      unconfirmed?: true
    }
  | { kind: 'session'; sessionId: string }
  | { kind: 'unknown' }

// Refuse input if deeper nesting prevents a direct route.
const MAX_FRAME_DEPTH = 6
const MAX_CLOSED_ROOT_DEPTH = 6
const PROBE_OBJECT_GROUP = 'orca-focused-frame-probe'
const PROBE_WORLD_NAME = 'orca-focused-frame-probe'

// Runs on a document or a shadow root.
const FOCUSED_ELEMENT_FUNCTION = `function () {
  let element = this.activeElement
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement
  const tag = element?.tagName
  if (tag === 'IFRAME' || tag === 'FRAME' || tag === 'FENCEDFRAME' || tag === 'OBJECT' || tag === 'EMBED') return element
  // A fresh body is not a text target, but an editable body is a valid editing host.
  if (!element || element.isContentEditable) return Boolean(element)
  if (element === document.body || element === document.documentElement) return false
  // Any other element may be the host of a closed shadow root that holds the focus.
  return element.matches('input, textarea, select, button, a') || element
}`

type ProbeSite = { sessionId?: string; contextId?: number; targetId?: string }
type FocusProbe =
  | { outcome: 'ok'; frameId: string | null; focusedElement: boolean }
  | { outcome: 'failed' | 'timeout' }

function closedShadowRootId(node: Record<string, unknown> | null): number | null {
  const roots = node?.shadowRoots
  const root: unknown = Array.isArray(roots) ? roots[0] : null
  return isPlainRecord(root) &&
    root.shadowRootType === 'closed' &&
    typeof root.backendNodeId === 'number'
    ? root.backendNodeId
    : null
}

async function probeFocusedFrame(send: GuestSessionCdpSender, at: ProbeSite): Promise<FocusProbe> {
  let evaluated = await settle(
    send(
      'Runtime.evaluate',
      {
        expression: `(${FOCUSED_ELEMENT_FUNCTION}).call(document)`,
        objectGroup: PROBE_OBJECT_GROUP,
        ...(at.contextId === undefined ? {} : { contextId: at.contextId })
      },
      at.sessionId
    )
  )
  let holdsObjects = false
  try {
    for (let depth = 0; depth < MAX_CLOSED_ROOT_DEPTH; depth += 1) {
      if (evaluated.outcome !== 'ok') {
        return evaluated
      }
      const result = readRecord(evaluated.value, 'result')
      if (!result) {
        return { outcome: 'failed' }
      }
      const objectId = readString(result, 'objectId')
      if (!objectId) {
        return { outcome: 'ok', frameId: null, focusedElement: depth > 0 || result.value === true }
      }
      holdsObjects = true
      const described = await settle(send('DOM.describeNode', { objectId, depth: 0 }, at.sessionId))
      if (described.outcome !== 'ok') {
        return described
      }
      const node = readRecord(described.value, 'node')
      const frameId = readString(node, 'frameId')
      const backendNodeId = closedShadowRootId(node)
      if (frameId || backendNodeId === null) {
        return { outcome: 'ok', frameId, focusedElement: !frameId }
      }
      const root = await settle(
        send('DOM.resolveNode', { backendNodeId, objectGroup: PROBE_OBJECT_GROUP }, at.sessionId)
      )
      if (root.outcome !== 'ok') {
        return root
      }
      evaluated = await settle(
        send(
          'Runtime.callFunctionOn',
          {
            functionDeclaration: FOCUSED_ELEMENT_FUNCTION,
            objectId: readString(readRecord(root.value, 'object'), 'objectId'),
            objectGroup: PROBE_OBJECT_GROUP
          },
          at.sessionId
        )
      )
    }
    return { outcome: 'failed' }
  } finally {
    if (holdsObjects) {
      void send(
        'Runtime.releaseObjectGroup',
        { objectGroup: PROBE_OBJECT_GROUP },
        at.sessionId
      ).catch(() => undefined)
    }
  }
}

async function frameContext(
  send: GuestSessionCdpSender,
  sessionId: string | undefined,
  frameId: string
): Promise<number | null> {
  const created = await settle(
    send('Page.createIsolatedWorld', { frameId, worldName: PROBE_WORLD_NAME }, sessionId)
  )
  if (created.outcome !== 'ok' || created.value === null || typeof created.value !== 'object') {
    return null
  }
  const contextId: unknown = Object.getOwnPropertyDescriptor(
    created.value,
    'executionContextId'
  )?.value
  return typeof contextId === 'number' ? contextId : null
}

function routeFor(at: ProbeSite, focusedElement: boolean): FocusedFrameRoute {
  if (at.sessionId) {
    return { kind: 'session', sessionId: at.sessionId }
  }
  // Entering a same-site frame through its focused owner proves that frame holds focus.
  return {
    kind: 'widget',
    hasFocusedLocalFrame: focusedElement || at.contextId !== undefined,
    ...(at.contextId === undefined ? {} : { contextId: at.contextId })
  }
}

/** Follow focus through same-site contexts and cross-site sessions. */
export async function resolveFocusedFrameRoute(
  webContents: WebContents,
  send: GuestSessionCdpSender
): Promise<FocusedFrameRoute> {
  let at: ProbeSite = {}
  let reattached = false
  for (let depth = 0; depth < MAX_FRAME_DEPTH; depth += 1) {
    const probe = await probeFocusedFrame(send, at)
    if (probe.outcome !== 'ok') {
      const deadSession = probe.outcome === 'failed' && at.contextId === undefined
      if (deadSession && at.sessionId && at.targetId && !reattached) {
        // Debugger reattachment invalidates cached sessions; retry once with a fresh attach.
        forgetFrameSession(webContents, at.sessionId)
        reattached = true
        const fresh = await frameSessionFor(webContents, send, at.targetId)
        if (!fresh) {
          return { kind: 'unknown' }
        }
        at = { sessionId: fresh, targetId: at.targetId }
        continue
      }
      // Navigation can invalidate the root probe; widget keys still reach the guest, but text cannot
      // confirm a focused frame.
      return at.sessionId || at.contextId !== undefined
        ? { kind: 'unknown' }
        : { kind: 'widget', hasFocusedLocalFrame: false, unconfirmed: true }
    }
    if (!probe.frameId) {
      return routeFor(at, probe.focusedElement)
    }
    if (await isCrossSiteFrameTarget(webContents, send, probe.frameId)) {
      const sessionId = await frameSessionFor(webContents, send, probe.frameId)
      if (!sessionId) {
        return { kind: 'unknown' }
      }
      at = { sessionId, targetId: probe.frameId }
      reattached = false
      continue
    }
    const contextId = await frameContext(send, at.sessionId, probe.frameId)
    if (contextId === null) {
      return { kind: 'unknown' }
    }
    at = { ...at, contextId }
  }
  return { kind: 'unknown' }
}
