import type { WslMoveOtherDaemon } from '../../../../shared/wsl-move/wsl-move-other-daemon'
import { listLiveDaemonProtocols } from '../../launch/daemon-generation-liveness'
import { getDaemonRuntimeDirPath } from '../../launch/daemon-launch-paths'
import {
  PREVIOUS_DAEMON_PROTOCOL_VERSIONS,
  PROTOCOL_VERSION
} from '../../protocol/daemon-protocol-version'
import { newerDaemonRelaysChats } from '../routing/daemon-newer-protocol-hold'
import { getAllDaemonAdapters } from './daemon-provider-routing'
import { getDaemonProvider, getRetainedRelayClients } from './daemon-provider-state'

/** A running daemon this app's terminal listing leaves out; `unknown` when any can't be ruled out. */
export async function findUnlistedLiveDaemon(
  runtimeDir = getDaemonRuntimeDirPath()
): Promise<WslMoveOtherDaemon | null> {
  const live = await listLiveDaemonProtocols(runtimeDir, [
    PROTOCOL_VERSION,
    ...PREVIOUS_DAEMON_PROTOCOL_VERSIONS
  ])
  if (!live) {
    return 'unknown'
  }
  const provider = getDaemonProvider()
  const accounted = new Set([
    ...(provider ? getAllDaemonAdapters(provider) : []).map((each) => each.protocolVersion),
    // Kept only for its chats: it gave its terminals to the current daemon and starts no more.
    // Never connect to ask: an empty daemon can exit when its only client leaves.
    ...[...getRetainedRelayClients()]
      .filter((client) => client.getDaemonIdentity()?.retainedForChats)
      .map((client) => client.protocolVersion)
  ])
  const other = live.filter((protocol) => !accounted.has(protocol))
  const newer = other.filter((protocol) => protocol > PROTOCOL_VERSION)
  if (newer.length > 0) {
    return newer.some(newerDaemonRelaysChats) ? 'newer-with-chats' : 'newer'
  }
  return other.length > 0 ? 'older' : null
}
