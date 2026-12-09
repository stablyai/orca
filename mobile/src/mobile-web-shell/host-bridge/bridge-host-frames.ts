import { BRIDGE_PROTOCOL_VERSION } from '../bridge/protocol/bridge-frame-fields'
import type { BridgeHostMessage } from '../bridge/protocol/bridge-envelope'
import { captureBridgeError } from '../bridge/protocol/bridge-error-capture'
import {
  BridgePageRouteGrantsSchema,
  type BridgePageRouteGrants
} from '../bridge/protocol/bridge-page-route-grants'
import { BRIDGE_LIVENESS_PROBE_FRAME } from '../bridge/page-lifecycle/bridge-page-liveness'
import type { BridgeHostDiagnostic } from './bridge-host-contract'

export type BridgeHostFrames = {
  // True only after native post resolves; a vanished view rejects. Resolution proves handoff, not page receipt or one-shot consumption.
  readonly postJson: (json: string) => Promise<boolean>
  readonly sendJson: (json: string) => void
  readonly send: (frame: BridgeHostMessage) => void
  readonly sendError: (id: string, error: unknown) => void
}

// Check document openness, not just view existence: posts between close and ready could reach the next document; disposed hosts cannot post.
export function createBridgeHostFrames(args: {
  post: (json: string) => Promise<void>
  isOpen: () => boolean
  onDiagnostic?: (diagnostic: BridgeHostDiagnostic) => void
}): BridgeHostFrames {
  // Report once so repeated foreground/frame failures cannot bury the first cause.
  let postFailureReported = false

  function reportPostFailure(error: unknown): void {
    if (postFailureReported) {
      return
    }
    postFailureReported = true
    args.onDiagnostic?.({ kind: 'post-failed', error })
  }

  async function postJson(json: string): Promise<boolean> {
    if (!args.isOpen()) {
      return false
    }
    try {
      // Await inside try so synchronous throws and rejected posts both stay out of the client’s state-change fan-out.
      await args.post(json)
      return true
    } catch (error) {
      reportPostFailure(error)
      return false
    }
  }

  function sendJson(json: string): void {
    void postJson(json)
  }

  return {
    postJson,
    sendJson,
    // Frame producers already serialized values or captured errors, so no cyclic/unserializable values remain.
    send: (frame) => {
      sendJson(JSON.stringify(frame))
    },
    sendError: (id, error) => {
      sendJson(
        JSON.stringify({
          v: BRIDGE_PROTOCOL_VERSION,
          type: 'error',
          id,
          error: captureBridgeError(error)
        })
      )
    }
  }
}

export function parseBridgeHostPageRouteGrants(
  pageRouteGrants: readonly { pathname: string; grants: readonly string[] }[] | undefined
): { readonly data?: BridgePageRouteGrants; readonly issue: string | null } {
  if (pageRouteGrants === undefined) {
    return { issue: null }
  }
  const parsed = BridgePageRouteGrantsSchema.safeParse(pageRouteGrants)
  return parsed.success
    ? { data: parsed.data, issue: null }
    : { issue: parsed.error.issues[0]?.message ?? 'unknown' }
}

export async function postBridgeLivenessProbe(args: {
  sessionId: string
  expectedSessionId: string
  probeId: string
  canDeliver: boolean
  postJson: (json: string) => Promise<boolean>
}): Promise<boolean> {
  if (!args.canDeliver || args.expectedSessionId !== args.sessionId) {
    return false
  }
  return args.postJson(
    JSON.stringify({
      v: BRIDGE_PROTOCOL_VERSION,
      type: BRIDGE_LIVENESS_PROBE_FRAME,
      sessionId: args.sessionId,
      probeId: args.probeId
    })
  )
}
