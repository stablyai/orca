import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { WorkspaceCleanupRunner } from './workspace-cleanup-runner'
import { memoizeSuccessfulLoad } from '#shared/concurrency/memoize-successful-load'
import { getWorkspaceCleanupRunner } from './workspace-cleanup-runner-registry'
import {
  hasWorkspaceCleanupWork,
  isWorkspaceCleanupRulesChangeEvent
} from './workspace-cleanup-rules-state'

type GateDeps = {
  runtime: OrcaRuntimeService
  store: RuntimeStore
  isQuitting: () => boolean
  load: (afterRuleLessStartup: boolean) => Promise<WorkspaceCleanupRunner | null>
}

/** Starts the cleanup runner at launch only when a rule or chat-history cleanup is on; with nothing on,
 *  a scheduled run does nothing, so the runner loads on the change that turns one on or on first use. */
export function createWorkspaceCleanupRunnerGate(deps: GateDeps): {
  ensure: () => Promise<WorkspaceCleanupRunner | null>
  startAtLaunch: () => Promise<unknown>
} {
  const { runtime, store, isQuitting } = deps
  let ruleLessStartup = false
  const ensure = memoizeSuccessfulLoad(() =>
    deps.load(ruleLessStartup).then((runner) => {
      // Shutdown stopped whatever runner was registered before this load finished.
      if (isQuitting()) {
        runner?.stop()
      }
      return runner
    })
  )

  const watchForRules = (): void => {
    const unsubscribe = runtime.parts.events.clientEvents.on(
      (event) => {
        if (!isWorkspaceCleanupRulesChangeEvent(event)) {
          return
        }
        // A runner loaded on first use meanwhile follows rule changes itself.
        if (getWorkspaceCleanupRunner(runtime)) {
          unsubscribe()
          return
        }
        if (isQuitting() || !hasWorkspaceCleanupWork(store)) {
          return
        }
        unsubscribe()
        ensure().catch((error: unknown) => {
          console.warn('[workspace-cleanup] startup after a rule change failed:', error)
          if (!isQuitting()) {
            watchForRules()
          }
        })
      },
      // Counting as a consumer would turn on per-chunk terminal output scanning on headless hosts.
      { consumesTerminalSideEffects: false }
    )
  }

  return {
    ensure,
    startAtLaunch: () => {
      if (isQuitting() || getWorkspaceCleanupRunner(runtime)) {
        return Promise.resolve()
      }
      if (hasWorkspaceCleanupWork(store)) {
        return ensure()
      }
      ruleLessStartup = true
      watchForRules()
      return Promise.resolve()
    }
  }
}
