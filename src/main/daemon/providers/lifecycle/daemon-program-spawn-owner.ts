import { randomUUID } from 'node:crypto'
import { supportsPtyProgramSpawn } from '../../protocol/daemon-protocol-version'
import { daemonOwnsFreshPersistentPtys, getDaemonProvider } from './daemon-provider-state'
import { getCurrentDaemonAdapter } from './daemon-provider-routing'

const generationIds = new WeakMap<object, string>()

/** Who a fresh `program` spawn would run on now, so a change before dispatch can be told: the
 *  current daemon generation, or this process while no daemon owns fresh terminals. Null where
 *  that daemon is too old to run one. */
export function freshProgramSpawnOwner(): string | null {
  const provider = getDaemonProvider()
  if (!provider || !daemonOwnsFreshPersistentPtys()) {
    return 'in-process'
  }
  const current = getCurrentDaemonAdapter(provider)
  if (!supportsPtyProgramSpawn(current.protocolVersion)) {
    return null
  }
  let id = generationIds.get(current)
  if (!id) {
    id = randomUUID()
    generationIds.set(current, id)
  }
  return `daemon:${current.protocolVersion}:${id}`
}
