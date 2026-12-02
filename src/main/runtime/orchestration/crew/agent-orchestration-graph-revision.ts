import { isDeepStrictEqual } from 'node:util'
import type { RuntimeAgentOrchestrationProjection } from './runtime-agent-orchestration-projection'
import type { AgentStatusOrchestrationContext } from '../../../../shared/agent-status/contracts/agent-status-types'

type Contexts = Record<string, AgentStatusOrchestrationContext>

const DEFAULT_CACHE_TTL_MS = 1_000

/**
 * A window graph reply carries the projection only when it differs from the revision the window applied.
 * Invalidates on DB worker/federated changes, agent-status flips, leaf changes, and session commits;
 * falls back to a 1s TTL so time-based presentation windows still converge cleanly.
 */
export class AgentOrchestrationGraphRevision {
  private revision = 0
  private published: Contexts = {}
  private hasPublished = false
  private dirty = true
  private builtAt = -Infinity
  private lastSessionRevision: number | undefined = undefined
  private readonly cacheTtlMs: number
  private readonly now: () => number
  private readonly getSessionRevision?: () => number | undefined

  constructor(
    private readonly projection: Pick<RuntimeAgentOrchestrationProjection, 'buildByPaneKey'>,
    options: {
      cacheTtlMs?: number
      now?: () => number
      getSessionRevision?: () => number | undefined
    } = {}
  ) {
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
    this.now = options.now ?? Date.now
    this.getSessionRevision = options.getSessionRevision
  }

  invalidate(): void {
    this.dirty = true
  }

  since(base: number | undefined): {
    agentOrchestrationRevision: number
    agentOrchestrationByPaneKey?: Contexts
  } {
    const currentTime = this.now()
    const sessionRevision = this.getSessionRevision?.()
    if (
      this.dirty ||
      this.revision === 0 ||
      sessionRevision !== this.lastSessionRevision ||
      currentTime - this.builtAt >= this.cacheTtlMs
    ) {
      const next = this.projection.buildByPaneKey()
      const contexts = next ?? {}
      if (this.revision === 0 || !isDeepStrictEqual(contexts, this.published)) {
        this.revision++
        this.published = contexts
      }
      this.hasPublished = next !== undefined
      this.dirty = false
      this.builtAt = currentTime
      this.lastSessionRevision = sessionRevision
    }
    return base === this.revision || !this.hasPublished
      ? { agentOrchestrationRevision: this.revision }
      : { agentOrchestrationRevision: this.revision, agentOrchestrationByPaneKey: this.published }
  }
}
