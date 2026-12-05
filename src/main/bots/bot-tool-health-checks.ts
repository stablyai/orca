// The checks that start a bot's servers to see what needs signing in: one per bot, agent, scope and
// settings at a time, shared by every client that asks meanwhile. A client that lets go drops only
// its own interest; the check, with its CLI and servers, stops once nobody is left waiting on it.

import type { BotToolProblem } from '../../shared/bot-tools'

type Problems = Record<string, BotToolProblem>
/** One request under way, and the client that made it. */
type WaitingRequest = { readonly client: string }
type Check = {
  botId: string
  controller: AbortController
  result: Promise<Problems>
  waiting: Set<WaitingRequest>
}

const checks = new Map<string, Check>()

/** Which check a request joins: one under other settings (`basis`) is another check. */
export const botToolHealthCheckKey = (
  agent: string,
  remote: boolean,
  basis: string | undefined
): string => `${agent}\0${remote ? 'remote' : 'all'}\0${basis ?? ''}`

function leave(id: string, check: Check, request: WaitingRequest): void {
  if (!check.waiting.delete(request) || check.waiting.size > 0) {
    return
  }
  check.controller.abort()
  if (checks.get(id) === check) {
    checks.delete(id)
  }
}

/**
 * Runs `run`, or joins the same check already under way. `client` names the asker for
 * `cancelBotToolHealthChecks`; `signal` ending (its request cancelled or its connection gone)
 * drops this request's interest too.
 */
export async function sharedBotToolHealthCheck(
  botId: string,
  key: string,
  client: string,
  signal: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<Problems>
): Promise<Problems> {
  signal?.throwIfAborted()
  const id = `${botId}\0${key}`
  let check = checks.get(id)
  if (!check) {
    const controller = new AbortController()
    const started = run(controller.signal)
    const created: Check = {
      botId,
      controller,
      waiting: new Set(),
      result: started.finally(() => {
        if (checks.get(id) === created) {
          checks.delete(id)
        }
      })
    }
    checks.set(id, created)
    check = created
  }
  const joined = check
  const request: WaitingRequest = { client }
  joined.waiting.add(request)
  const letGo = (): void => leave(id, joined, request)
  signal?.addEventListener('abort', letGo, { once: true })
  try {
    return await joined.result
  } finally {
    signal?.removeEventListener('abort', letGo)
    joined.waiting.delete(request)
  }
}

/**
 * `client` lets go of every check of the bot it asked for, and a check nobody else waits on stops;
 * without `client` (the bot is going), every check of the bot stops.
 */
export function cancelBotToolHealthChecks(botId: string, client?: string): void {
  for (const [id, check] of checks) {
    if (check.botId !== botId) {
      continue
    }
    if (client === undefined) {
      check.controller.abort()
      checks.delete(id)
      continue
    }
    for (const request of check.waiting) {
      if (request.client === client) {
        leave(id, check, request)
      }
    }
  }
}
