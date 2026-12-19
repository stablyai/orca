import type { HookListenerState } from '../../../shared/agent-hook-listener/listener-state'
import {
  AntigravityHookTranscriptPrefetcher,
  prefetchAntigravityHookTranscriptReadsWithin
} from '../../../shared/agent-hook-listener/providers/antigravity/antigravity-hook-transcript-prefetch'
import { withPrefetchedAntigravityTranscriptReads } from '../../../shared/agent-hook-listener/providers/antigravity/antigravity-transcript-prefetch-scope'
import {
  CodexHookRolloutPrefetcher,
  prefetchCodexHookRolloutReadsWithin
} from '../../../shared/agent-hook-listener/providers/codex/codex-hook-rollout-prefetch'
import { withPrefetchedRolloutReads } from '../../../shared/agent-hook-listener/providers/codex/codex-rollout-prefetch-scope'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import {
  prefetchAntigravitySwarmForHook,
  withPrefetchedAntigravitySwarmSnapshot,
  type AntigravitySwarmHookPrefetchOptions
} from './server-antigravity-swarm-enrichment'

export type PrefetchedHookScope = {
  run: <T>(fn: () => T) => T
  release: () => void
}

/** Keeps provider transcript/rollout opens off Electron main for both live hooks and spool replay (#43539, #55044). */
export class ServerHookTranscriptPrefetch {
  private readonly codex = new CodexHookRolloutPrefetcher()
  private readonly antigravity = new AntigravityHookTranscriptPrefetcher()
  private readonly swarmOptions?: AntigravitySwarmHookPrefetchOptions

  constructor(options?: { swarm?: AntigravitySwarmHookPrefetchOptions }) {
    this.swarmOptions = options?.swarm
  }

  async prefetchLive(
    state: HookListenerState,
    source: AgentHookSource,
    body: unknown
  ): Promise<PrefetchedHookScope | undefined> {
    if (source === 'codex') {
      const prefetch = await this.codex.prefetch(state, body)
      return {
        run: (fn) => withPrefetchedRolloutReads(prefetch.reads, fn),
        release: prefetch.release
      }
    }
    if (source === 'antigravity') {
      const swarmPromise = prefetchAntigravitySwarmForHook(state, body, this.swarmOptions)
      const prefetch = await this.antigravity.prefetch(state, body)
      let swarmSnapshot
      try {
        swarmSnapshot = await swarmPromise
      } catch {
        swarmSnapshot = null
      }
      return {
        run: (fn) =>
          withPrefetchedAntigravitySwarmSnapshot(swarmSnapshot, () =>
            withPrefetchedAntigravityTranscriptReads(prefetch.reads, fn)
          ),
        release: prefetch.release
      }
    }
    return undefined
  }

  prefetchSpool(
    state: HookListenerState,
    source: AgentHookSource,
    body: unknown
  ): Promise<PrefetchedHookScope> | undefined {
    if (source === 'codex') {
      return prefetchCodexHookRolloutReadsWithin(state, body).then((reads) => ({
        run: (fn) => withPrefetchedRolloutReads(reads, fn),
        release: () => reads.batch.release()
      }))
    }
    if (source === 'antigravity') {
      return Promise.all([
        prefetchAntigravityHookTranscriptReadsWithin(state, body),
        prefetchAntigravitySwarmForHook(state, body, this.swarmOptions)
      ]).then(([reads, swarmSnapshot]) => ({
        run: (fn) =>
          withPrefetchedAntigravitySwarmSnapshot(swarmSnapshot, () =>
            withPrefetchedAntigravityTranscriptReads(reads, fn)
          ),
        release: () => undefined
      }))
    }
    return undefined
  }
}
