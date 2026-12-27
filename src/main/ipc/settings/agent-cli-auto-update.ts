import type { StorePartsPick } from '../../persistence/loading-store/store-parts'
import { answerAgentCliAutoUpdateCard } from '../../agent-cli-update/agent-cli-consent'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { AGENT_CLI_AUTO_UPDATE_IPC_CHANNELS } from '../../../shared/backend/backend-local-tools-ipc-channels'
import { broadcastToAllWindows } from '../../host/full-window-broadcast-port'
import { registerIpcHandlers, type IpcHandleRegistrar } from '../lazy-ipc-group'
import type { Store } from '../../persistence/loading-store/store'
import { onSystemResume } from '../../power/system-power-lifecycle'
import { agentCliAutoUpdate } from '../../runtime/construction/runtime-agent-cli-auto-update'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  AGENT_CLI_AUTO_UPDATE_FIRST_DAY_MS,
  nextAgentCliAutoUpdateDefault,
  pendingAgentCliAutoUpdateDefault
} from '../../../shared/updater/agent-cli-update-mode'

type DefaultStore = Pick<Store, 'getSettings' | 'updateSettings'> &
  StorePartsPick<{ preferences: 'getOnboarding' }>

/** Turns auto-update on by default when it is due, holding one timer only during a first day. */
export function followAgentCliAutoUpdateDefault(store: DefaultStore, installedVersion: string) {
  let timer: NodeJS.Timeout | undefined
  let stopResume: (() => void) | undefined
  const dispose = () => {
    clearTimeout(timer)
    stopResume?.()
    timer = undefined
    stopResume = undefined
  }
  const settle = () => {
    const now = Date.now()
    const onboardingOpen = store.parts.preferences.getOnboarding().closedAt === null
    const next = nextAgentCliAutoUpdateDefault(
      store.getSettings(),
      onboardingOpen,
      installedVersion,
      now
    )
    if (next) {
      store.updateSettings({ agentCliAutoUpdateDefault: next }, { notifyListeners: true })
    }
    const pending = pendingAgentCliAutoUpdateDefault(store.getSettings())
    if (!pending) {
      return dispose()
    }
    clearTimeout(timer)
    timer = undefined
    // Past due with onboarding open: closing it settles, so there is nothing to wait for.
    if (pending.startsAt > now) {
      const wait = Math.min(pending.startsAt - now, AGENT_CLI_AUTO_UPDATE_FIRST_DAY_MS)
      timer = setTimeout(settle, wait).unref()
    }
    // Timers pause while the computer sleeps.
    stopResume ??= onSystemResume(settle)
  }
  settle()
  return { settle, dispose }
}

type AgentCliAutoUpdateIpcChannel = (typeof AGENT_CLI_AUTO_UPDATE_IPC_CHANNELS)[number]

export function registerAgentCliAutoUpdate(
  runtime: OrcaRuntimeService,
  store: Store,
  ipc: IpcHandleRegistrar<AgentCliAutoUpdateIpcChannel>
): () => void {
  const service = agentCliAutoUpdate(runtime)
  const byDefault = followAgentCliAutoUpdateDefault(store, getAppEnvironment().getVersion())
  let state = service.state
  const onChanged = (next: typeof state): void => {
    state = next
    broadcastToAllWindows('agentCliAutoUpdate:changed', state)
  }
  service.changed = onChanged
  registerIpcHandlers(ipc, {
    'agentCliAutoUpdate:getState': () => state,
    'agentCliAutoUpdate:evaluate': () => {
      byDefault.settle()
      service.loaded?.schedule()
    },
    'agentCliAutoUpdate:answerCard': (_event, mode: unknown) => {
      if (mode !== 'auto' && mode !== 'remind') {
        throw new Error('Invalid agent CLI update choice')
      }
      return answerAgentCliAutoUpdateCard(store, mode)
    }
  })
  return () => {
    byDefault.dispose()
    if (service.changed === onChanged) {
      service.changed = undefined
    }
  }
}
