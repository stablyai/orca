// The host list's and each bot's problems check: one per key at a time, shared by every client that
// asks meanwhile. A client that lets go drops only its own interest; the check, with its CLI and
// servers, stops once nobody is left waiting on it.
import type { BotToolProblem } from '../../shared/bot-tools'

type Problems = Record<string, BotToolProblem>
/** One request under way, and the client that made it. */
type WaitingRequest = { readonly client: string; readonly cancel: () => void }
type Check = {
  controller: AbortController
  result: Promise<Problems>
  waiting: Set<WaitingRequest>
}

const checks = new Map<string, Check>()

function leave(key: string, check: Check, request: WaitingRequest): void {
  if (!check.waiting.delete(request)) {
    return
  }
  request.cancel()
  if (check.waiting.size > 0) {
    return
  }
  check.controller.abort()
  if (checks.get(key) === check) {
    checks.delete(key)
  }
}

/**
 * Runs `run` for `key`, or joins the run under way. `client` names the asker for
 * `cancelHostListHealthChecks`; `signal` ending (its request cancelled or its connection gone)
 * drops this request's interest too and settles this caller immediately.
 */
export async function joinHostListHealthCheck(
  key: string,
  client: string,
  signal: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<Problems>
): Promise<Problems> {
  signal?.throwIfAborted()
  let check = checks.get(key)
  if (!check) {
    const controller = new AbortController()
    const started = run(controller.signal)
    const created: Check = {
      controller,
      waiting: new Set(),
      result: started.finally(() => {
        if (checks.get(key) === created) {
          checks.delete(key)
        }
      })
    }
    // Avoid unhandled rejection if all callers cancel via their per-caller race before `started` rejects.
    created.result.catch(() => {})
    checks.set(key, created)
    check = created
  }
  const joined = check
  let cancelSelf!: () => void
  const cancelled = new Promise<never>((_resolve, reject) => {
    cancelSelf = () => reject(new Error('stopped'))
  })
  cancelled.catch(() => {})
  const request: WaitingRequest = { client, cancel: cancelSelf }
  joined.waiting.add(request)
  const letGo = (): void => leave(key, joined, request)
  signal?.addEventListener('abort', letGo, { once: true })
  try {
    return await Promise.race([joined.result, cancelled])
  } finally {
    signal?.removeEventListener('abort', letGo)
    joined.waiting.delete(request)
  }
}

/** `client` lets go of every check it asked for; a check nobody else waits on stops. */
export function cancelHostListHealthChecks(client: string): void {
  for (const [key, check] of checks) {
    for (const request of check.waiting) {
      if (request.client === client) {
        leave(key, check, request)
      }
    }
  }
}
