/** Updates to the software on the computer itself, run where it is installed; spread into the
 *  execution-host routes. */
export const MOBILE_HOST_UPDATE_RPC_METHODS = [
  // Edit computer's agent CLI rows; gated on agent-cli-update.mobile.v1. A run joins one already going.
  'agentCliUpdate.check',
  'agentCliUpdate.run',
  // Edit computer's agent rows show each CLI's version; gated on agent-cli-versions.v1.
  'agentCliUpdate.versions',
  // Edit computer's Orca row and update sheet; gated on updater.mobile.v1. The restart waits for the
  // phone's confirm naming what restartImpact says will stop.
  'updater.getStatus',
  'updater.check',
  'updater.download',
  'updater.install',
  'updater.restartImpact'
] as const

/** The desktop's own SSH-managed servers, which only it can update; spread into the paired-desktop
 *  routes so a call naming the server is still answered by the desktop. Gated on managedServer.mobile.v1. */
export const MOBILE_MANAGED_SERVER_RPC_METHODS = [
  'managedServer.status',
  'managedServer.update'
] as const
