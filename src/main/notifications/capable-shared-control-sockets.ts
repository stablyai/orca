import { getRuntimeEnvironmentStatusSnapshots } from '../runtime/environments/connections/runtime-environment-request-connections'
import {
  listReadySharedControlSockets,
  type ReadySharedControlSocket
} from '../runtime/environments/connections/runtime-environment-shared-control-answers'

export function listCapableSharedControlSockets(capability: string): ReadySharedControlSocket[] {
  const ready = listReadySharedControlSockets()
  if (ready.length === 0) {
    return ready
  }
  const capable = new Set(
    getRuntimeEnvironmentStatusSnapshots()
      .filter((snapshot) => snapshot.status?.capabilities?.includes(capability))
      .map((snapshot) => snapshot.environmentId)
  )
  return ready.filter((target) => capable.has(target.environmentId))
}
