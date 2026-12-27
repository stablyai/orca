import { teamSharingOn } from '../bots/team-share/team-sharing-switch'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { ConnectorRuntimeKind } from './connector-machine'

/** Whether this computer can let a teammate's phone in and cut it off again. Not a server: it never
 *  registers, so it would hear of a removed phone only once its pass ran out. */
export function takesSharePhones(
  runtime: Pick<OrcaRuntimeService, 'phoneAccess' | 'botShareDevices'>,
  kind: ConnectorRuntimeKind
): boolean {
  const hasKey = Boolean(runtime.botShareDevices?.getE2EEPublicKey())
  return kind === 'desktop' && runtime.phoneAccess !== null && hasKey && teamSharingOn()
}
