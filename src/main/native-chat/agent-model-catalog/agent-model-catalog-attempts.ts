import type { StructuredAgentResolutionOperation } from '../agent-launch/structured-agent-command-resolution'
import type { AgentModelCatalogProgress } from './agent-model-catalog-discovery'
import type { AgentModelCatalogSuccess } from './agent-model-catalog-entry'
import { AgentModelCatalogListingStoppedError } from './agent-model-catalog-failures'
import { AGENT_MODEL_CATALOG_PICKER_WAIT_MS } from './agent-model-catalog-listing-waiters'

/** Half a picker's wait, since the process starts later than the wait a Retry follows. */
const AGENT_MODEL_CATALOG_SLOW_LISTING_MS = AGENT_MODEL_CATALOG_PICKER_WAIT_MS / 2

type Observation = {
  read: () => AgentModelCatalogSuccess
  known: (model: string) => boolean
}

/** The abort reason travels through composed signals, including the ACP launch gate. */
export class AgentModelCatalogRestart extends AgentModelCatalogListingStoppedError {
  blocked = false

  static prevent(signal?: AbortSignal): void {
    if (signal?.reason instanceof AgentModelCatalogRestart) {
      signal.reason.blocked = true
    }
  }

  static checkClose(signal: AbortSignal | undefined, result: unknown): void {
    if (!(signal?.reason instanceof AgentModelCatalogRestart)) {
      return
    }
    if (
      !result ||
      typeof result !== 'object' ||
      !('root' in result) ||
      result.root !== 'exited' ||
      ('tree' in result && result.tree != null && result.tree !== 'exited')
    ) {
      signal.reason.blocked = true
    }
  }
}

/** One listing's successive processes: a restart replaces only the process, never its readers. */
export function createAgentModelCatalogAttempts() {
  let attempt: { startedAt: number; restart: () => void } | undefined
  return {
    restartIfSlow(): void {
      if (attempt && Date.now() - attempt.startedAt >= AGENT_MODEL_CATALOG_SLOW_LISTING_MS) {
        attempt.restart()
      }
    },
    async run(input: {
      stopped: AbortSignal
      current: () => boolean
      publish: (success: AgentModelCatalogSuccess, accountKnown?: boolean) => void
      defer: (observation: Observation | undefined) => void
      demanded: () => ReadonlySet<string>
      list: (
        owner: StructuredAgentResolutionOperation,
        progress: AgentModelCatalogProgress
      ) => Promise<AgentModelCatalogSuccess>
    }): Promise<AgentModelCatalogSuccess> {
      for (;;) {
        const restart = new AbortController()
        attempt = {
          startedAt: Date.now(),
          restart: () => {
            input.defer(undefined)
            restart.abort(new AgentModelCatalogRestart('Model listing restart requested'))
          }
        }
        const signal = AbortSignal.any([input.stopped, restart.signal])
        const current = (): boolean => input.current() && !signal.aborted
        const progress: AgentModelCatalogProgress = Object.assign(
          (success: AgentModelCatalogSuccess, accountKnown?: boolean) => {
            if (current()) {
              input.publish(success, accountKnown)
            }
          },
          {
            defer: (read: Observation['read'], known: Observation['known']) => {
              if (current()) {
                input.defer({ read, known })
              }
            },
            demanded: input.demanded
          }
        )
        try {
          const success = await input.list({ current, signal }, progress)
          if (!restart.signal.aborted || !input.current()) {
            return success
          }
        } catch (error) {
          if (!restart.signal.aborted || !input.current()) {
            throw error
          }
        } finally {
          attempt = undefined
        }
        const reason: unknown = restart.signal.reason
        if (reason instanceof AgentModelCatalogRestart && reason.blocked) {
          throw reason
        }
      }
    }
  }
}
