// Async prefetch and bounded fast locator for Antigravity Swarm directories on the hook server.

import { join } from 'node:path'
import { readFirstString } from '../../../shared/agent-hook-listener/interactive-tool'
import type { HookListenerState } from '../../../shared/agent-hook-listener/listener-state'
import { registerAntigravityPrefetchController } from '../../../shared/agent-hook-listener/providers/antigravity/antigravity-transcript-async-reads'
import type { SwarmSnapshot } from '../../../shared/antigravity-swarm/antigravity-swarm-types'
import {
  isPathWithinRealBrain,
  isValidSwarmConversationId,
  resolveBrainSubpath,
  resolveTerminalSwarmBrainDirs,
  type LocatedSwarm
} from '../../antigravity/antigravity-swarm-paths'
import { antigravitySwarmStore } from '../../antigravity/antigravity-swarm-store'

const NEGATIVE_PROBE_TTL_MS = 1_500
const MAX_NEGATIVE_CACHE_ENTRIES = 256
const DEFAULT_MAX_IN_FLIGHT_SWARM_READS = 4
export const SWARM_HOOK_PREFETCH_MAX_MS = 2_000
const BRAIN_TRANSCRIPT_RE = /^(.*[^\\/])[\\/]+brain[\\/]+.+$/i

const negativeProbeCache = new Map<string, number>()
let inFlightSwarmReads = 0

let prefetchedSwarmScope: { active: boolean; snapshot: SwarmSnapshot | null } = {
  active: false,
  snapshot: null
}

/** Extracts `<appData>` from an Antigravity transcript path (`<appData>/brain/<convId>/...`). */
export function extractAntigravityAppDataDir(
  transcriptPath: string | undefined
): string | undefined {
  if (!transcriptPath) {
    return undefined
  }
  const match = BRAIN_TRANSCRIPT_RE.exec(transcriptPath)
  return match?.[1] || undefined
}

export function readObjectRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null
  }
  return Object.fromEntries(Object.entries(value))
}

export function readHookPayloadObject(body: unknown): Record<string, unknown> | null {
  const root = readObjectRecord(body)
  if (!root) {
    return null
  }
  return readObjectRecord(root.payload) ?? root
}

/** Runs `fn` inside a prefetched swarm scope so hook normalization performs zero sync fs calls. */
export function withPrefetchedAntigravitySwarmSnapshot<T>(
  snapshot: SwarmSnapshot | null,
  fn: () => T
): T {
  const previous = prefetchedSwarmScope
  prefetchedSwarmScope = { active: true, snapshot }
  try {
    return fn()
  } finally {
    prefetchedSwarmScope = previous
  }
}

export function getPrefetchedAntigravitySwarmScope(): {
  active: boolean
  snapshot: SwarmSnapshot | null
} {
  return prefetchedSwarmScope
}

function isNegativeCached(cacheKey: string, now: number): boolean {
  const until = negativeProbeCache.get(cacheKey)
  if (until === undefined) {
    return false
  }
  if (now < until) {
    return true
  }
  negativeProbeCache.delete(cacheKey)
  return false
}

function recordNegativeMiss(cacheKey: string, now: number): void {
  if (negativeProbeCache.size >= MAX_NEGATIVE_CACHE_ENTRIES) {
    const oldest = negativeProbeCache.keys().next().value
    if (oldest !== undefined) {
      negativeProbeCache.delete(oldest)
    }
  }
  negativeProbeCache.set(cacheKey, now + NEGATIVE_PROBE_TTL_MS)
}

async function probeDirectSwarmAsync(
  brainDir: string,
  convId: string
): Promise<LocatedSwarm | null> {
  const swarmDir = resolveBrainSubpath(brainDir, convId, '.system_generated', 'swarm')
  if (!swarmDir) {
    return null
  }
  const [hasMembers, hasAnchor] = await Promise.all([
    isPathWithinRealBrain(brainDir, join(swarmDir, 'members.json'), true),
    isPathWithinRealBrain(brainDir, join(swarmDir, 'swarm.json'), true)
  ])
  if (!hasMembers && !hasAnchor) {
    return null
  }
  return { brainDir, swarmRootConvId: convId, swarmDir, hasMembers, hasAnchor }
}

/** Async Swarm snapshot reader for an Antigravity terminal conversation. */
export async function readSwarmSnapshotForConversation(
  conversationId: string,
  transcriptPath: string | undefined,
  options: { userHome?: string; now?: number; signal?: AbortSignal } = {}
): Promise<SwarmSnapshot | null> {
  if (options.signal?.aborted || !isValidSwarmConversationId(conversationId)) {
    return null
  }
  const now = options.now ?? Date.now()
  const extraAppDataDir = extractAntigravityAppDataDir(transcriptPath)
  const brainDirs = resolveTerminalSwarmBrainDirs({
    ...(options.userHome ? { userHome: options.userHome } : {}),
    ...(extraAppDataDir ? { extraAppDataDirs: [extraAppDataDir] } : {})
  })
  const cacheKey = `${conversationId}\0${brainDirs.join('\0')}`
  if (isNegativeCached(cacheKey, now)) {
    return null
  }
  for (const brainDir of brainDirs) {
    if (options.signal?.aborted) {
      return null
    }
    const located = await probeDirectSwarmAsync(brainDir, conversationId)
    if (options.signal?.aborted) {
      return null
    }
    if (located) {
      const result = await antigravitySwarmStore.readSwarm(located, { tail: 1, now })
      if (options.signal?.aborted) {
        return null
      }
      return result.ok && result.status === 'snapshot' && result.snapshot ? result.snapshot : null
    }
  }
  recordNegativeMiss(cacheKey, now)
  return null
}

export type AntigravitySwarmHookPrefetchOptions = {
  maxWaitMs?: number
  maxInFlight?: number
  readSnapshot?: (
    conversationId: string,
    transcriptPath: string | undefined,
    options?: { userHome?: string; now?: number; signal?: AbortSignal }
  ) => Promise<SwarmSnapshot | null>
}

/** Bounded, cancellable async pre-check for `ServerHookTranscriptPrefetch`: never stalls hook FIFO. */
export async function prefetchAntigravitySwarmForHook(
  state: HookListenerState,
  body: unknown,
  options: AntigravitySwarmHookPrefetchOptions = {}
): Promise<SwarmSnapshot | null> {
  try {
    const maxWaitMs = options.maxWaitMs ?? SWARM_HOOK_PREFETCH_MAX_MS
    const maxInFlight = Math.max(1, options.maxInFlight ?? DEFAULT_MAX_IN_FLIGHT_SWARM_READS)
    if (maxWaitMs <= 0 || inFlightSwarmReads >= maxInFlight) {
      return null
    }
    const root = readObjectRecord(body)
    const hookPayload = readHookPayloadObject(body)
    const rawPaneKey = root?.paneKey
    const paneKey = typeof rawPaneKey === 'string' ? rawPaneKey.trim() : ''
    const previous = paneKey ? state.lastStatusByPaneKey.get(paneKey) : undefined
    const conversationId =
      (previous?.payload.agentType === 'antigravity' ? previous.providerSession?.id : undefined) ??
      (hookPayload
        ? readFirstString(hookPayload, ['conversationId', 'conversation_id'])
        : undefined)
    if (!conversationId) {
      return null
    }
    const transcriptPath =
      (previous?.payload.agentType === 'antigravity'
        ? previous.providerSession?.transcriptPath
        : undefined) ??
      (hookPayload
        ? readFirstString(hookPayload, ['transcriptPath', 'transcript_path'])
        : undefined)

    const controller = new AbortController()
    const unregister = registerAntigravityPrefetchController(
      state,
      paneKey || undefined,
      controller
    )
    const reader = options.readSnapshot ?? readSwarmSnapshotForConversation
    try {
      return await new Promise<SwarmSnapshot | null>((resolve) => {
        let settled = false
        const finish = (value: SwarmSnapshot | null): void => {
          if (settled) {
            return
          }
          settled = true
          clearTimeout(timer)
          controller.signal.removeEventListener('abort', onAbort)
          resolve(value)
        }
        const onAbort = (): void => finish(null)
        const timer = setTimeout(() => {
          controller.abort()
          finish(null)
        }, maxWaitMs)
        timer.unref?.()
        controller.signal.addEventListener('abort', onAbort, { once: true })
        if (controller.signal.aborted) {
          finish(null)
          return
        }
        // Hold the slot until the underlying reader actually settles, even after timeout.
        inFlightSwarmReads += 1
        Promise.resolve()
          .then(() => reader(conversationId, transcriptPath, { signal: controller.signal }))
          .then(
            (snapshot) => finish(controller.signal.aborted ? null : snapshot),
            () => finish(null)
          )
          .finally(() => {
            inFlightSwarmReads = Math.max(0, inFlightSwarmReads - 1)
          })
      })
    } finally {
      unregister()
    }
  } catch {
    return null
  }
}
