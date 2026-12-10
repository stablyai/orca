import { readBotHostStatus } from '@/lib/bot-host-status'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { BOTS_TOOLS_OWNED_SIGN_IN_RUNTIME_CAPABILITY } from '../../../../shared/bot-runtime-capabilities'

/** The name of each bot host's computer as it last said it, for "Update Orca on …". */
const hostNames = new Map<ExecutionHostId, string>()
export function botToolHostName(hostId: ExecutionHostId): string | null {
  return hostNames.get(hostId) ?? null
}

/** Whether the host runs Orca's own sign-in for this window's devices; remembers its computer name. */
export async function hostSignsInForDevices(hostId: ExecutionHostId): Promise<boolean> {
  const status = await readBotHostStatus(hostId)
  if (status?.machineName) {
    hostNames.set(hostId, status.machineName)
  }
  return status?.capabilities?.includes(BOTS_TOOLS_OWNED_SIGN_IN_RUNTIME_CAPABILITY) === true
}

export function clearBotToolHostNames(): void {
  hostNames.clear()
}
