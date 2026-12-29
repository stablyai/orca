// The CLI announces a worker as an unnamed tool call titled with its name, then a link to its session in the reply.

import { perplexityTaskId } from './perplexity-session-export'

const MAX_LINK_TEXT = 2_000
// A label can't contain `[`, so a run of them is scanned once, not once per bracket.
const WORKER_LINK =
  /\[([^[\]\n]+)\]\((https:\/\/www\.perplexity\.ai\/computer\/tasks\/[0-9a-f-]{36})\)/gu

export type StartedPerplexityWorker = { id: string; label: string; callId: string }

export type PerplexityWorkerLinks = {
  spawnCalled(label: string, callId: string): void
  replied(text: string): void
}

export function createPerplexityWorkerLinks(
  started: (worker: StartedPerplexityWorker) => void
): PerplexityWorkerLinks {
  /** Calls still waiting for their link, by the worker name the link repeats. */
  const calls = new Map<string, string>()
  let reply = ''
  return {
    spawnCalled: (label, callId) => void calls.set(label, callId),
    replied(text) {
      reply += text
      for (const [link, label, url] of reply.matchAll(WORKER_LINK)) {
        const id = perplexityTaskId(url)
        const callId = label === undefined ? undefined : calls.get(label)
        // Without its spawn call the link is something the agent wrote, not a worker it started.
        if (!id || !label || !callId) {
          continue
        }
        reply = reply.slice(reply.indexOf(link) + link.length)
        calls.delete(label)
        started({ id, label, callId })
      }
      // Kept for a link split across chunks.
      reply = reply.slice(-MAX_LINK_TEXT)
    }
  }
}
