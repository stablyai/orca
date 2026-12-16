import { isDeepStrictEqual } from 'node:util'
import type { RuntimeAgentOrchestrationProjection } from './runtime-agent-orchestration-projection'
import type { AgentStatusOrchestrationContext } from '../../../../shared/agent-status/contracts/agent-status-types'
import type { OrchestrationReplyInputs } from './orchestration-reply-inputs'

type Contexts = Record<string, AgentStatusOrchestrationContext>

const DEFAULT_CACHE_TTL_MS = 1_000

/**
 * A window graph reply carries the projection only when it differs from the revision the window applied.
 * Rebuilds when invalidated or when a polled input moved; the 1s TTL covers what only the clock changes.
 */
export class AgentOrchestrationGraphRevision {
  private revision = 0
  private published: Contexts = {}
  private tasks: Contexts | undefined
  private hasPublished = false
  private dirty = true
  private builtAt = -Infinity
  private builtFrom: readonly unknown[] = []
  private readonly cacheTtlMs: number
  private readonly now: () => number
  private readonly readInputs?: (invalidate: () => void) => OrchestrationReplyInputs

  constructor(
    private readonly projection: Pick<
      RuntimeAgentOrchestrationProjection,
      'buildByPaneKey' | 'forWindow'
    >,
    options: {
      cacheTtlMs?: number
      now?: () => number
      readInputs?: (invalidate: () => void) => OrchestrationReplyInputs
    } = {}
  ) {
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
    this.now = options.now ?? Date.now
    this.readInputs = options.readInputs
  }

  invalidate = (): void => {
    this.dirty = true
  }

  private refresh(): void {
    const currentTime = this.now()
    const inputs = this.readInputs?.(this.invalidate)
    if (
      this.dirty ||
      this.revision === 0 ||
      inputs?.pending ||
      (inputs && !sameRevisions(inputs.revisions, this.builtFrom)) ||
      // A wall clock stepped backward would otherwise hold the cache until it caught up.
      currentTime < this.builtAt ||
      currentTime - this.builtAt >= this.cacheTtlMs
    ) {
      const tasks = this.projection.buildByPaneKey()
      const next = this.projection.forWindow(tasks)
      const contexts = next ?? {}
      if (this.revision === 0 || !isDeepStrictEqual(contexts, this.published)) {
        this.revision++
        this.published = contexts
      }
      this.hasPublished = next !== undefined
      this.tasks = next === tasks && tasks ? this.published : tasks
      this.dirty = false
      this.builtAt = currentTime
      // Read again: the build consumes queued invalidations and may issue handles itself.
      this.builtFrom = this.readInputs?.(this.invalidate).revisions ?? []
    }
  }

  /** Current projection, rebuilding only when inputs moved or the clock TTL expired. */
  current(): Contexts | undefined {
    this.refresh()
    return this.tasks
  }

  since(base: number | undefined): {
    agentOrchestrationRevision: number
    agentOrchestrationByPaneKey?: Contexts
  } {
    this.refresh()
    return base === this.revision || !this.hasPublished
      ? { agentOrchestrationRevision: this.revision }
      : { agentOrchestrationRevision: this.revision, agentOrchestrationByPaneKey: this.published }
  }
}

function sameRevisions(left: readonly unknown[], right: readonly unknown[]): boolean {
  return (
    left.length === right.length && left.every((value, index) => Object.is(value, right[index]))
  )
}
