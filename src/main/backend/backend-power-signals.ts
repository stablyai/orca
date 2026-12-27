import {
  BACKEND_SYSTEM_RESUME_NOTIFY_CHANNEL,
  BACKEND_SYSTEM_SUSPEND_NOTIFY_CHANNEL
} from '../../shared/backend/backend-control-lane'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import { publishSystemResume, publishSystemSuspend } from '../power/system-power-lifecycle'

export type InstallBackendPowerSignalsOptions = {
  registrar: Pick<AgentHookIpcRegistrar, 'on' | 'removeListener'>
}

/** Mirrors main's OS sleep/wake signals into the backend process's power lifecycle listeners. */
export function installBackendPowerSignals(options: InstallBackendPowerSignalsOptions): () => void {
  const { registrar } = options
  let disposed = false

  const onSuspend = (): void => {
    if (!disposed) {
      publishSystemSuspend()
    }
  }
  const onResume = (): void => {
    if (!disposed) {
      publishSystemResume()
    }
  }

  registrar.on(BACKEND_SYSTEM_SUSPEND_NOTIFY_CHANNEL, onSuspend)
  registrar.on(BACKEND_SYSTEM_RESUME_NOTIFY_CHANNEL, onResume)

  return () => {
    if (disposed) {
      return
    }
    disposed = true
    registrar.removeListener?.(BACKEND_SYSTEM_SUSPEND_NOTIFY_CHANNEL, onSuspend)
    registrar.removeListener?.(BACKEND_SYSTEM_RESUME_NOTIFY_CHANNEL, onResume)
  }
}
