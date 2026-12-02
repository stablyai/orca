import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { normalizeRepoSourceControlAiOverrides } from '../../../shared/source-control/ai/settings/source-control-ai-repo-settings'
import { ANTIGRAVITY_HEADLESS_GENERATION_RUNTIME_CAPABILITY } from '../../../shared/source-control/runtime/source-control-runtime-capabilities'
import type { RemoteRuntimePassthroughSocket } from '../../../shared/remote-runtime/remote-runtime-passthrough-socket'
import { splitWorktreeId } from '../../../shared/worktree/id'
import type { RelayedPhoneReplies } from './relayed-phone-replies'

/** Total budget for relayed Antigravity preflight probes, leaving ample headroom inside mobile's 30s RPC deadline. */
export const RELAY_ANTIGRAVITY_PREFLIGHT_TIMEOUT_MS = 5_000

/** Per-connection cache of whether the connected host advertises git.antigravity-headless-generation.v1. */
export type RelayAntigravityCapabilityCache = {
  antigravityHeadlessSupported?: boolean
  inFlight?: Promise<boolean | null>
}

export type RelayAntigravityProbeArgs = {
  socket: RemoteRuntimePassthroughSocket
  replies: RelayedPhoneReplies
  isCurrent: () => boolean
  timeoutMs: number
  capabilityCache?: RelayAntigravityCapabilityCache
  signal?: AbortSignal
  connectionSignal?: AbortSignal
}

const antigravityGenerationStatus = lazyZodSchema(() =>
  z.looseObject({
    ok: z.literal(true),
    result: z.looseObject({
      capabilities: z.array(z.string()).optional()
    })
  })
)

const relayedWorktreeShowReply = lazyZodSchema(() =>
  z.looseObject({
    ok: z.literal(true),
    result: z.looseObject({
      worktree: z.looseObject({ repoId: z.string() })
    })
  })
)

const relayedRepoListReply = lazyZodSchema(() =>
  z.looseObject({
    ok: z.literal(true),
    result: z.looseObject({
      repos: z.array(
        z.looseObject({
          id: z.string(),
          sourceControlAi: z.unknown().optional()
        })
      )
    })
  })
)

function waitForWithSignal<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  timeoutMs: number
): Promise<T> {
  if (signal?.aborted) {
    return Promise.reject(new Error('The relayed request was cancelled.'))
  }
  if (timeoutMs <= 0) {
    return Promise.reject(new Error('Timed out confirming the executing Orca server.'))
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const finish = (outcome: () => void): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      outcome()
    }
    const onAbort = (): void => {
      finish(() => reject(new Error('The relayed request was cancelled.')))
    }
    const timer = setTimeout(() => {
      finish(() => reject(new Error('Timed out confirming the executing Orca server.')))
    }, timeoutMs)
    signal?.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error))
    )
  })
}

async function probeHostAntigravitySupport(
  args: RelayAntigravityProbeArgs,
  probeTimeoutMs: number,
  probeSignal?: AbortSignal
): Promise<boolean | null> {
  const id = `relay-antigravity-generation:${randomUUID()}`
  const reply = await args.replies.request(
    id,
    () => args.socket.send(JSON.stringify({ id, method: 'status.get' })),
    probeTimeoutMs,
    probeSignal
  )
  if (!args.isCurrent()) {
    return null
  }
  const status = antigravityGenerationStatus.safeParse(reply)
  if (!status.success) {
    throw new Error('Unable to confirm the executing Orca server. Try again.')
  }
  return (
    status.data.result.capabilities?.includes(
      ANTIGRAVITY_HEADLESS_GENERATION_RUNTIME_CAPABILITY
    ) === true
  )
}

export async function hostSupportsAntigravityGeneration(
  args: RelayAntigravityProbeArgs,
  remainingMs: () => number
): Promise<boolean | null> {
  const cache = args.capabilityCache
  if (cache?.antigravityHeadlessSupported !== undefined) {
    return cache.antigravityHeadlessSupported
  }
  if (!cache) {
    return probeHostAntigravitySupport(args, remainingMs(), args.signal)
  }
  if (!cache.inFlight) {
    const probeTimeoutMs = Math.min(args.timeoutMs, RELAY_ANTIGRAVITY_PREFLIGHT_TIMEOUT_MS)
    const probe = probeHostAntigravitySupport(args, probeTimeoutMs, args.connectionSignal).then(
      (supported) => {
        if (cache.inFlight === probe) {
          cache.inFlight = undefined
        }
        if (supported !== null && args.isCurrent()) {
          cache.antigravityHeadlessSupported = supported
        }
        return supported
      },
      (error) => {
        if (cache.inFlight === probe) {
          cache.inFlight = undefined
        }
        throw error
      }
    )
    // Prevent unhandled rejection if the only caller aborts before the shared status probe settles.
    void probe.catch(() => undefined)
    cache.inFlight = probe
  }
  return waitForWithSignal(cache.inFlight, args.signal, remainingMs())
}

export async function readHostRepoOverride(
  args: RelayAntigravityProbeArgs,
  worktree: string,
  remainingMs: () => number
): Promise<{ sourceControlAi?: ReturnType<typeof normalizeRepoSourceControlAiOverrides> } | null> {
  const knownRepoId = worktree.startsWith('id:')
    ? (splitWorktreeId(worktree.slice(3))?.repoId ?? null)
    : null
  const overrideTimeoutMs = remainingMs()
  if (overrideTimeoutMs <= 0) {
    throw new Error('Timed out confirming the executing Orca server.')
  }
  const overrideAbort = new AbortController()
  const onParentAbort = (): void => overrideAbort.abort()
  if (args.signal?.aborted) {
    overrideAbort.abort()
  } else {
    args.signal?.addEventListener('abort', onParentAbort, { once: true })
  }
  try {
    let repoId: string
    let listReply: unknown
    if (knownRepoId) {
      repoId = knownRepoId
      const listId = `relay-antigravity-repos:${randomUUID()}`
      listReply = await args.replies.request(
        listId,
        () => args.socket.send(JSON.stringify({ id: listId, method: 'repo.list', params: {} })),
        overrideTimeoutMs,
        overrideAbort.signal
      )
    } else {
      const showId = `relay-antigravity-worktree:${randomUUID()}`
      const listId = `relay-antigravity-repos:${randomUUID()}`
      const [showReply, resolvedListReply] = await Promise.all([
        args.replies.request(
          showId,
          () =>
            args.socket.send(
              JSON.stringify({ id: showId, method: 'worktree.show', params: { worktree } })
            ),
          overrideTimeoutMs,
          overrideAbort.signal
        ),
        args.replies.request(
          listId,
          () => args.socket.send(JSON.stringify({ id: listId, method: 'repo.list', params: {} })),
          overrideTimeoutMs,
          overrideAbort.signal
        )
      ])
      if (!args.isCurrent()) {
        return null
      }
      const parsedShow = relayedWorktreeShowReply.safeParse(showReply)
      if (!parsedShow.success) {
        throw new Error('Unable to confirm the executing Orca server. Try again.')
      }
      repoId = parsedShow.data.result.worktree.repoId
      listReply = resolvedListReply
    }
    if (!args.isCurrent()) {
      return null
    }
    const parsedList = relayedRepoListReply.safeParse(listReply)
    if (!parsedList.success) {
      throw new Error('Unable to confirm the executing Orca server. Try again.')
    }
    const matched = parsedList.data.result.repos.find((repo) => repo.id === repoId)
    if (!matched || matched.sourceControlAi === undefined) {
      return null
    }
    return { sourceControlAi: normalizeRepoSourceControlAiOverrides(matched.sourceControlAi) }
  } finally {
    args.signal?.removeEventListener('abort', onParentAbort)
    // Cancel the sibling probe immediately if either concurrent call rejects first.
    overrideAbort.abort()
  }
}
