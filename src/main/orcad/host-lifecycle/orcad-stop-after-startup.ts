import { closeRemoteServerUpdater } from '../../runtime/hosts/management/remote-server-updater'
import { abortOrcadCandidateCommit } from './orcad-supervisor-channel'

/**
 * The stop a shutdown signal runs. RPC serves before startup resolves, so an update a client
 * started in that window is cancelled here, not only by the runtime cleanup that startup gates.
 */
export async function stopOrcadAfterStartup(
  startup: Promise<{ stop: () => Promise<void> }>
): Promise<void> {
  // An uncommitted candidate would otherwise hold startup, and so this stop, until the deadline.
  abortOrcadCandidateCommit('stop requested')
  const updaterClosed = closeRemoteServerUpdater()
  await (await startup).stop()
  await updaterClosed
}
