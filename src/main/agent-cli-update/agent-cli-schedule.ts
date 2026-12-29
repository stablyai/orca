import {
  captureAgentCliPolicy,
  onTeamCapabilitiesInvalidated
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import type { AutoUpdateAgent } from '../../shared/updater/agent-cli-update-mode'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { consentWrite } from './agent-cli-consent'
import { localHint } from './agent-cli-installed-version'
import { cachedTarget } from './agent-cli-auto-update-offer'

type Fence = ReturnType<typeof captureAgentCliPolicy>
export function createAgentCliSchedule(
  store: Pick<RuntimeStore, 'onSettingsChanged'>,
  automatic: (fence: Fence) => boolean,
  busy: () => boolean,
  evaluate: (fence: Fence, row?: undefined, agent?: AutoUpdateAgent) => Promise<unknown>,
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
      const fence = captureAgentCliPolicy()
      try {
        if (automatic(fence) && !busy()) {
          if (!cachedTarget()) {
            const releases = await import('./agent-cli-latest-release')
            if (automatic(fence)) {
              await releases.latestAgentCliReleaseWithFreshness({ kind: 'claude' })
            }
          }
          if (due === timer) {
            await evaluate(fence)
          }
        }
        for (const agent of ['codex', 'opencode2'] as const) {
          if (due === timer && automatic(fence) && localHint(agent).version) {
            await evaluate(fence, undefined, agent)
          }
        }
        for (const agent of ['omp', 'copilot'] as const) {
          if (due !== timer || !automatic(fence)) {
            break
          }
          try {
            await evaluate(fence, undefined, agent)
          } catch (error) {
            console.warn('[agent-cli-update] Scheduled check failed', error)
          }
        }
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
