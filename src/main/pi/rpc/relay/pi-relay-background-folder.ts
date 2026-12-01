import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { providerRelayRoute } from '../../../provider-relay/provider-relay-route'
import type { PiRpcResolvedLaunch } from '../launch/rpc-launch-resolution'
import { PI_KEPT_PROBE_FOLDER_PREFIX } from '../background-work/rpc-background-work-bridge'

/** Where Pi may outlive this app, its bridge folder is named for no app run (see the reclaim). */
export function piRelayBackgroundWork(launch: PiRpcResolvedLaunch): PiRpcResolvedLaunch {
  const work = launch.backgroundWork
  if (!work || !providerRelayRoute()) {
    return launch
  }
  const directory = join(dirname(work.directory), `${PI_KEPT_PROBE_FOLDER_PREFIX}${randomUUID()}`)
  return { ...launch, backgroundWork: { ...work, directory } }
}
