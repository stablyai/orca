import type { PtyTransport } from '../pty-transport/pty-transport-types'
import { isWslOrcadEnvironmentId } from '#shared/remote-runtime/wsl-hosts/wsl-host-environment-id'

/**
 * The host a pane's error offers Connect or Start for: the owner host, while it waits on the user's
 * Connect or is a WSL host that stopped idle, and only for a pane that runs there. A bridged or local
 * pane keeps its own error UI.
 */
export function paneHostConnectTarget(args: {
  awaitingConnect: boolean
  hostStoppedIdle: boolean
  ownerEnvironmentId: string | null
  transport: Pick<PtyTransport, 'getRuntimeEnvironmentId'> | undefined
}): string | null {
  const { awaitingConnect, hostStoppedIdle, ownerEnvironmentId, transport } = args
  if (
    !ownerEnvironmentId ||
    !(awaitingConnect || (hostStoppedIdle && isWslOrcadEnvironmentId(ownerEnvironmentId)))
  ) {
    return null
  }
  // Why only when unknown: a bridged pane reports null on purpose and must not borrow the owner's server.
  const paneEnvironmentId = transport?.getRuntimeEnvironmentId
    ? transport.getRuntimeEnvironmentId()
    : ownerEnvironmentId
  return paneEnvironmentId === ownerEnvironmentId ? ownerEnvironmentId : null
}
