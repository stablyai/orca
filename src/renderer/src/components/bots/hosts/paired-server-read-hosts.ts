// A shared agent's host keeps its switches and prompts for its owner and refuses them to a
// teammate, so no paired-server read here asks it.
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { sharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'

export function readsPairedServerAsks(hostId: ExecutionHostId): boolean {
  return sharedBotHostOf(hostId) === null
}
