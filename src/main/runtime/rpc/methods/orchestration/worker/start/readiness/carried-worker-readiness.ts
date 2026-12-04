import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeTerminalPromptDelivery } from '../../../../../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import type { CarriedWorkerPromptReadiness } from '../../../../../../terminal/wait/carried-worker-prompt-readiness'
import type { TerminalReadinessCreation } from '../../../../../../terminal/wait/launched-agent-composer-readiness'
import type { WorkerReadinessWaitArgs } from './worker-start-background-readiness'

/** Wire a carried launch's registered spawn baseline and brief-fetch watch into worker readiness. */
export function createCarriedWorkerReadiness(args: {
  runtime: Pick<
    OrcaRuntimeService,
    | 'registerCarriedLaunchPromptDelivery'
    | 'forgetTerminalAgentPromptRequest'
    | 'observeTerminalAgentPrompt'
  >
  db: OrchestrationDb
  dispatchId: string
  handle: string
  agent: TuiAgent | null
  requestId: string
}): {
  carriedPrompt: CarriedWorkerPromptReadiness
  promptDelivery: () => RuntimeTerminalPromptDelivery | undefined
} {
  const baseline = args.runtime.registerCarriedLaunchPromptDelivery(
    args.handle,
    args.agent,
    args.requestId
  )
  let observed: RuntimeTerminalPromptDelivery | undefined
  return {
    carriedPrompt: {
      ...(args.agent ? { agent: args.agent } : {}),
      hasFetchedBrief: () =>
        Boolean(args.db.getDispatchContextById(args.dispatchId)?.brief_fetched_at),
      onBriefFetched: (listener) => args.db.onDispatchBriefFetched(args.dispatchId, listener),
      ...(baseline?.observation === 'supported'
        ? {
            onBriefWon: () => args.runtime.forgetTerminalAgentPromptRequest(args.handle, baseline),
            observeTurnStart: (timeoutMs: number, signal: AbortSignal) =>
              args.runtime.observeTerminalAgentPrompt(args.handle, baseline, timeoutMs, signal)
          }
        : {}),
      onObservedPrompt: (prompt) => {
        observed = prompt
      }
    },
    promptDelivery: () => observed ?? baseline
  }
}

export function buildWorkerReadinessState(args: {
  runtime: Pick<
    OrcaRuntimeService,
    | 'registerCarriedLaunchPromptDelivery'
    | 'forgetTerminalAgentPromptRequest'
    | 'observeTerminalAgentPrompt'
  >
  setupStage: { db: OrchestrationDb; dispatchId: string; terminalHandle: string }
  agent: TuiAgent | undefined
  reusesTerminal: boolean
  placed: {
    terminalCreation?: TerminalReadinessCreation
    startupPromptCarried?: boolean
    promptCarried?: boolean
  }
  requestId: string
}): {
  requestId: string
  readiness: WorkerReadinessWaitArgs
  carriedDelivery: () => {
    startupPromptCarried?: true
    carriedPromptDelivery?: RuntimeTerminalPromptDelivery
  }
} {
  const carried = args.placed.startupPromptCarried
    ? createCarriedWorkerReadiness({
        runtime: args.runtime,
        db: args.setupStage.db,
        dispatchId: args.setupStage.dispatchId,
        handle: args.setupStage.terminalHandle,
        agent: args.agent ?? null,
        requestId: args.requestId
      })
    : undefined
  return {
    requestId: args.requestId,
    readiness: {
      agent: args.agent,
      reusesTerminal: args.reusesTerminal,
      creation: args.placed.terminalCreation,
      ...(carried ? { carriedPrompt: carried.carriedPrompt } : {}),
      // An env-carrier launch's readiness is the launched process's liveness, not a TUI state.
      ...(args.placed.promptCarried ? { promptCarried: true } : {})
    },
    carriedDelivery: () =>
      carried ? { startupPromptCarried: true, carriedPromptDelivery: carried.promptDelivery() } : {}
  }
}
