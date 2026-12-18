import type { PtyTransport } from '../pty-transport/pty-transport-types'

/**
 * The host a pane's error offers Connect for: the owner host, while it waits on the user's Connect,
 * and only for a pane that runs there. A bridged or local pane keeps its own error UI.
 */
export function paneHostConnectTarget(args: {
  awaitingConnect: boolean
  ownerEnvironmentId: string | null
  transport: Pick<PtyTransport, 'getRuntimeEnvironmentId'> | undefined
}): string | null {
  const { awaitingConnect, ownerEnvironmentId, transport } = args
  if (!awaitingConnect || !ownerEnvironmentId) {
    return null
  }
  // Why only when unknown: a bridged pane reports null on purpose and must not borrow the owner's server.
  const paneEnvironmentId = transport?.getRuntimeEnvironmentId
    ? transport.getRuntimeEnvironmentId()
    : ownerEnvironmentId
  return paneEnvironmentId === ownerEnvironmentId ? ownerEnvironmentId : null
}
