import { StringDecoder } from 'node:string_decoder'
import { isStrictRootClaudeFrame } from '../turns/claude-turn-opening'
import {
  readClaudeFrameString,
  readClaudeOpenedPermissionMode,
  readClaudePermissionMode,
  readClaudeReportedPermissionMode
} from '../startup/claude-structured-init-proof'

export type ClaudeFullAccessPolicy = {
  /** Each raw stdout chunk, no later than the SDK reads it. */
  observe: (chunk: Buffer | string) => void
  /** Whether Claude still ran in Full access, or Plan entered from it, where this request appeared. */
  allows: (requestId: string) => boolean
  /** Claude's latest reported mode in wire order, decoded; undefined before its first report. */
  mode: () => string | null | undefined
  /** An agent kept from before this app: its mode since its launch is unknown until it reports. */
  reattached: () => void
  /** The chat's latest permission pick, from its pick sequencer: only Full access lets Claude's
   *  reports of it auto-approve, and another pick stops it at once, waiting requests included. */
  picked: (fullAccess: boolean) => void
  close: () => void
  retained: () => { partialChars: number; requests: number }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Auto-approves exactly where the chat's latest pick is Full access and Claude, in wire order,
 *  runs Full access or Plan entered from it: a Full access launch is that pick, or a kept agent's
 *  live pick (`live`: watching from that pick, so Claude's mode is unknown until it reports).
 *  The SDK answers permission requests straight from its reader while ordinary frames queue
 *  behind Orca's pausable consumer, and a stdout chunk is read ahead of the requests in it,
 *  so each request keeps the mode in effect at its own position in the stream. An in-CLI reset
 *  suspends it until the successor session reports a mode; a report under another id fails closed. */
export function createClaudeFullAccessPolicy(
  providerSessionId: string,
  live = false,
  /** Orca learned Claude refuses bypass. Claude reports no change while it stays in Plan, so a
   *  refusal Orca never reads (settings changed mid-Plan) shows only once Plan ends. */
  bypassRefused: () => boolean = () => false
): ClaudeFullAccessPolicy {
  const decoder = new StringDecoder('utf8')
  let picked = !live
  // Kept until the SDK hands the request to canUseTool or the process ends; a cancel still
  // reaches the callback as an abort, so dropping its entry early would apply a later mode.
  // 'plan': stamped in Plan entered from Full access, which a refusal learned since still stops.
  const modeAtRequest = new Map<string, boolean | 'plan'>()
  let mode: string | null | undefined
  // Plan keeps the mode it was entered from, as the interactive CLI keeps bypass in Plan.
  let beforePlan: string | null | undefined
  let reattached = live
  let closed = false
  let partial = ''
  let current = providerSessionId
  let armed = false
  const suspend = (): void => {
    // Never back to undefined, which a fresh launch reads as its own Full access.
    mode = null
    beforePlan = undefined
  }

  const remember = (request: unknown): void => {
    if (
      !isRecord(request) ||
      request.type !== 'control_request' ||
      !isRecord(request.request) ||
      request.request.subtype !== 'can_use_tool'
    ) {
      return
    }
    const requestId = readClaudeFrameString(request, 'request_id')
    // A redelivered id keeps its first position.
    if (requestId && !modeAtRequest.has(requestId)) {
      const running = mode === 'plan' ? beforePlan : mode
      const fullAccess = mode === undefined ? !reattached : running === 'full-access'
      modeAtRequest.set(requestId, picked && fullAccess && (mode === 'plan' ? 'plan' : true))
    }
  }

  const observeLine = (line: string): void => {
    // Each relevant key appears literally in its frame; anything else skips the parse. The opened
    // mode matters only until Claude's first report, so later lines skip that scan. While a reset
    // waits, init and result lines are parsed too, so an init without a mode still names the successor.
    if (
      !line.startsWith('{"type":"conversation_reset"') &&
      !line.includes('"permissionMode"') &&
      !line.includes('"can_use_tool"') &&
      (mode !== undefined || !line.includes('"current_permission_mode"')) &&
      !(armed && (line.includes('"init"') || line.includes('"result"')))
    ) {
      return
    }
    let frame: unknown
    try {
      frame = JSON.parse(line)
    } catch {
      return
    }
    if (!isRecord(frame)) {
      return
    }
    if (frame.type === 'control_request') {
      remember(frame)
      return
    }
    if (frame.type === 'control_response') {
      // Initialize's reply resends requests still waiting for an answer.
      const response = isRecord(frame.response) ? frame.response : null
      // Initialize's reply also names the mode Claude opened in, ahead of any Plan Orca restores.
      const opened = readClaudeOpenedPermissionMode(response?.response)
      if (mode === undefined && opened !== null && opened !== 'plan') {
        beforePlan = readClaudePermissionMode(opened)
      }
      const pending = response?.pending_permission_requests
      for (const request of Array.isArray(pending) ? pending : []) {
        remember(request)
      }
      return
    }
    if (!isStrictRootClaudeFrame(frame)) {
      return
    }
    const id = readClaudeFrameString(frame, 'session_id')
    if (frame.type === 'conversation_reset') {
      armed = id === current
      if (armed) {
        suspend()
      }
      return
    }
    if (armed && frame.type === 'system' && frame.subtype === 'init') {
      armed = false
      if (id !== null && id !== current) {
        current = id
      }
    } else if (armed && frame.type === 'result' && id === current) {
      armed = false
    }
    // Until the successor's init, a late report from the cleared session is not its mode.
    if (armed) {
      return
    }
    if (id !== current) {
      // A successor this policy missed the reset for: its reports cannot be trusted as ours.
      if (readClaudeReportedPermissionMode(frame) !== undefined) {
        suspend()
      }
      return
    }
    // Absent keeps the last report; ask, dontAsk and unknown modes suspend Full access, and so
    // does Plan entered from them.
    const reported = readClaudeReportedPermissionMode(frame)
    if (reported !== undefined) {
      // In wire order, ahead of any request Claude sends in that mode.
      mode = reported
      if (reported !== 'plan') {
        beforePlan = reported
      }
    }
  }

  return {
    observe: (chunk) => {
      if (closed) {
        return
      }
      const text = typeof chunk === 'string' ? chunk : decoder.write(chunk)
      // Scan only the new text, so a line spanning many chunks costs its length once.
      let start = 0
      for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n', start)) {
        observeLine(partial + text.slice(start, end))
        partial = ''
        start = end + 1
      }
      partial += text.slice(start)
    },
    allows: (requestId) => {
      const atRequest = modeAtRequest.get(requestId)
      modeAtRequest.delete(requestId)
      // A request Orca never saw on the wire has no position, so it never inherits a later mode.
      return picked && (atRequest === 'plan' ? !bypassRefused() : (atRequest ?? false))
    },
    mode: () => mode,
    reattached: () => {
      reattached = true
    },
    picked: (fullAccess) => {
      picked = fullAccess
      if (!fullAccess) {
        // Requests already waiting were stamped under the pick just replaced.
        for (const requestId of modeAtRequest.keys()) {
          modeAtRequest.set(requestId, false)
        }
      }
    },
    close: () => {
      closed = true
      partial = ''
      modeAtRequest.clear()
    },
    retained: () => ({ partialChars: partial.length, requests: modeAtRequest.size })
  }
}
