import { unregisterAgentCliConsent } from '../host-runtime-capabilities'
import type { createAgentCliAutoUpdate } from '../../agent-cli-update/agent-cli-auto-update'
import type { OrcaRuntimeService } from '../orca-runtime'
import type { AgentCliAutoUpdateState } from '../../../shared/updater/agent-cli-update-mode'
import { structuredAgentIdle } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentSessionHostRefusal } from '../agent-session/installation/structured-agent-session-host-refusal'

type Runner = ReturnType<typeof createAgentCliAutoUpdate>
type Service = {
  dispose: () => void
  ready: Promise<void>
  get: () => Promise<Runner>
  changed?: (state: AgentCliAutoUpdateState) => void
}
const services = new WeakMap<OrcaRuntimeService, Service>()
export function disposeAgentCliAutoUpdate(runtime: OrcaRuntimeService): void {
  unregisterAgentCliConsent(runtime)
  services.get(runtime)?.dispose()
}

export function agentCliAutoUpdate(this: OrcaRuntimeService): Service {
  const existing = services.get(this)
  if (existing) {
    return existing
  }
  let disposed = false
  let recovered = false
  const ready = this.structuredAgentSessionLaunchContinuation.continued.then(async (outcome) => {
    await outcome.goneCut
    recovered =
      !outcome.cutUnknown || (outcome.noHost === true && !structuredAgentSessionHostRefusal())
  })
  const busy = () => !structuredAgentIdle('claude', recovered) || this.hasLocalAgentPty('claude')
  const load = async () => {
    const { createAgentCliAutoUpdate } =
      await import('../../agent-cli-update/agent-cli-auto-update')
    if (disposed) {
      throw new Error('Agent CLI updater disposed')
    }
    return createAgentCliAutoUpdate(this.requireStore(), busy, (state) => service.changed?.(state))
  }
  let runner: Promise<Runner> | undefined
  const service: Service = {
    dispose: () => {
      disposed = true
      void runner?.then(
        (value) => value.dispose(),
        () => {}
      )
    },
    ready,
    get: () =>
      disposed ? Promise.reject(new Error('Agent CLI updater disposed')) : (runner ??= load())
  }
  services.set(this, service)
  return service
}
