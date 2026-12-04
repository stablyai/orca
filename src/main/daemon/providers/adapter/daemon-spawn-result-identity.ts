import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import type { DaemonCreateOrAttachResult as CreateOrAttachResult } from '../../protocol/daemon-create-or-attach-result'

export function daemonSpawnResultIdentity(
  result: CreateOrAttachResult
): Pick<
  PtySpawnResult,
  'incarnationId' | 'agentSessionEnsure' | 'launchAgent' | 'launchNote' | 'kiloStatusLaunchToken'
> {
  return {
    ...(result.incarnationId ? { incarnationId: result.incarnationId } : {}),
    ...(result.agentSessionEnsure ? { agentSessionEnsure: result.agentSessionEnsure } : {}),
    ...(result.launchAgent ? { launchAgent: result.launchAgent } : {}),
    ...(result.kiloStatusLaunchToken
      ? { kiloStatusLaunchToken: result.kiloStatusLaunchToken }
      : {}),
    ...(result.launchNote !== undefined ? { launchNote: result.launchNote } : {})
  }
}
