import type { IncomingMessage, ServerResponse } from 'node:http'
import { OPENCODE_STARTUP_PROMPT_CLAIM_PATH } from '../../../shared/agent-launch/startup/opencode-startup-prompt'
import { isHookRequestPayloadTooLargeError } from '../../../shared/agent-hook-listener/request-body'
import { resolveHookSource } from '../../../shared/agent-hook-listener/source-routing'
import {
  isHookRequestTruncatedError,
  type HookRequestTruncatedError
} from '../../../shared/agent-hook-listener/transport/agent-hook-transport-interference'

export function respondToHookRequestError(args: {
  error: unknown
  req: IncomingMessage
  res: ServerResponse
  pathname: string
  destroyedBySlowlorisCap: boolean
  transportInterference: {
    record: (detail: { source: string | null; error: HookRequestTruncatedError }) => void
  }
}): void {
  const { error, req, res, pathname, destroyedBySlowlorisCap, transportInterference } = args
  // Reset, not 413: POSIX hook scripts spool an event for replay only when curl fails (#15791).
  if (isHookRequestPayloadTooLargeError(error)) {
    console.warn(
      `[agent-hooks] refused ${resolveHookSource(pathname) ?? pathname}: ${error.message}`
    )
    req.destroy()
    return
  }
  if (pathname === OPENCODE_STARTUP_PROMPT_CLAIM_PATH) {
    if (isHookRequestTruncatedError(error) && !destroyedBySlowlorisCap) {
      res.writeHead(503)
      res.end()
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"allowed":false}')
    return
  }
  // Authenticated body truncation can interrupt all hook status; record it despite fail-open handling (#11217).
  if (isHookRequestTruncatedError(error) && !destroyedBySlowlorisCap) {
    transportInterference.record({ source: resolveHookSource(pathname) ?? null, error })
  }
  // Malformed hooks must not block the agent.
  res.writeHead(204)
  res.end()
}
