import { unregisterAgentCliConsent } from '../host-runtime-capabilities'
import { UPDATER_MAX_MS } from '../../agent-cli-update/agent-cli-updater-process'
import type { createAgentCliAutoUpdate } from '../../agent-cli-update/agent-cli-auto-update'
import type { OrcaRuntimeService } from '../orca-runtime'
import type { AgentCliAutoUpdateState } from '#shared/updater/agent-cli-update-mode'
import { structuredAgentIdle } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentSessionHostRefusal } from '../agent-session/installation/structured-agent-session-host-refusal'

type Runner = ReturnType<typeof createAgentCliAutoUpdate>
type Service = {
  dispose: () => void
  ready: Promise<void>
  activate: (replacement?: boolean) => void
  loaded?: Runner
  get: () => Promise<Runner>
  state: AgentCliAutoUpdateState
  changed?: (state: AgentCliAutoUpdateState) => void
}
const services = new WeakMap<OrcaRuntimeService, Service>()
export function disposeAgentCliAutoUpdate(runtime: OrcaRuntimeService): void {
  unregisterAgentCliConsent(runtime)
  services.get(runtime)?.dispose()
}

export function agentCliAutoUpdate(runtime: OrcaRuntimeService): Service {
  const existing = services.get(runtime)
  if (existing) {
    return existing
  }
  let disposed = false
  let activeAfter = Infinity
  let recovered = false
  const ready = runtime.parts.chats.structuredAgentSessionLaunchContinuation.continued.then(
    async (outcome) => {
      await outcome.goneCut
      recovered =
        !outcome.cutUnknown || (outcome.noHost === true && !structuredAgentSessionHostRefusal())
    }
  )
  const busy = (agent: AgentCliAutoUpdateState['agent'] = 'claude') =>
    (activeAfter !== 0 && performance.now() < activeAfter) ||
    !structuredAgentIdle(agent, recovered) ||
    runtime.parts.ptyHost.hasLocalAgentPty(agent) ||
    (agent === 'opencode2' &&
      (!structuredAgentIdle('opencode', recovered) ||
        runtime.parts.ptyHost.hasLocalAgentPty('opencode')))
  const load = async () => {
    const { createAgentCliAutoUpdate } =
      await import('../../agent-cli-update/agent-cli-auto-update')
    if (disposed) {
      throw new Error('Agent CLI updater disposed')
    }
    service.loaded = createAgentCliAutoUpdate(runtime.parts.host.requireStore(), busy, (state) => {
      service.state = state
      service.changed?.(state)
    })
    return service.loaded
  }
  let runner: Promise<Runner> | undefined
  const service: Service = {
    dispose: () => {
      disposed = true
      service.loaded?.dispose()
    },
    state: { agent: 'claude', status: 'idle' },
    ready,
    activate: (replacement = false) => {
      // A previous core's installer can outlive it, including one started by hand.
      const holdUntil = replacement ? performance.now() + UPDATER_MAX_MS : 0
      void ready
        .then(async () => {
          const value = await service.get()
          activeAfter = holdUntil
          await value.activate()
        })
        .catch((error) => console.warn('[agent-cli-update] Startup failed', error))
    },
    get: () =>
      disposed ? Promise.reject(new Error('Agent CLI updater disposed')) : (runner ??= load())
  }
  services.set(runtime, service)
  return service
}
