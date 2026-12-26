import type { AutoUpdateAgent } from '../../shared/updater/agent-cli-update-mode'
import {
  captureAgentCliPolicy,
  onTeamCapabilitiesInvalidated
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { consentWrite } from './agent-cli-consent'

type Fence = ReturnType<typeof captureAgentCliPolicy>
export function createAgentCliSchedule(
  store: Pick<RuntimeStore, 'onSettingsChanged'>,
  automatic: (fence: Fence) => boolean,
  evaluate: (fence: Fence, agent: AutoUpdateAgent) => Promise<unknown>,
  queued: () => AbortController | undefined,
  idle: () => void,
  start: () => Promise<void>
) {
  let current = captureAgentCliPolicy()
  let timer: NodeJS.Timeout | undefined
  let stop: (() => void) | undefined | null
  function cancel() {
    clearTimeout(timer)
    timer = undefined
    queued()?.abort()
  }
  const unsubscribe = onTeamCapabilitiesInvalidated(() => {
    if (current !== captureAgentCliPolicy()) {
      current = captureAgentCliPolicy()
      cancel()
      idle()
    }
    schedule()
  })
  async function sweep(fence = captureAgentCliPolicy()) {
    for (const agent of ['claude', 'omp', 'copilot'] as const) {
      if (!automatic(fence)) {
        return
      }
      try {
        await evaluate(fence, agent)
      } catch (error) {
        console.warn('[agent-cli-update] Scheduled check failed', error)
      }
    }
  }

  function schedule(hourly = false) {
    if (!stop) {
      return
    }
    const pending = consentWrite(store)
    if (pending instanceof Promise) {
      return void pending.then(() => schedule(hourly))
    }
    if (!automatic(captureAgentCliPolicy())) {
      return cancel()
    }
    if (timer) {
      return
    }
    const tick = async () => {
      const due = timer
      try {
        await sweep()
      } catch (error) {
        console.warn('[agent-cli-update] Scheduled check failed', error)
      } finally {
        if (due === timer) {
          timer = undefined
          schedule(true)
        }
      }
    }
    timer = setTimeout(tick, (hourly ? 3600000 : 15000) + Math.random() * 30000).unref()
  }

  return {
    activate() {
      if (stop !== undefined) {
        return
      }
      stop =
        store.onSettingsChanged?.((updates) => {
          if (
            'agentCliUpdateMode' in updates ||
            'checkAgentCliUpdates' in updates ||
            'agentCliAutoUpdateDefault' in updates
          ) {
            schedule()
          }
        }) ?? (() => {})
      schedule()
      return start()
    },
    evaluate: sweep,
    schedule,
    cancel,
    dispose() {
      unsubscribe()
      stop?.()
      stop = null
      cancel()
    }
  }
}
