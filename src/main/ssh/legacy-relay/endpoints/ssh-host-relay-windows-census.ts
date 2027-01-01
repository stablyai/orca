/** Ask every account-owned relay pipe, including other desktops, through its own bridge/credential. Unmapped pipes stay unverifiable unless proven foreign or gone; unseen shells must block conversion. */
import type { SshConnection } from '../../connection/ssh-connection'
import { RELAY_REMOTE_DIR } from '../../../managed-server/install/remote-install-root'
import { RELAY_INSTALL_MODEL } from '../../../managed-server/install/remote-install-model'
import type { HostRelayEndpointCensus } from './ssh-host-relay-endpoint-census'
import {
  windowsPipesNotRunHere,
  parseWindowsRelayInventory,
  windowsPipeAccessCommand,
  windowsRelayInventoryCommand
} from './ssh-host-relay-windows-inventory'
import { countRelayPtysOverBridge } from './ssh-relay-endpoint-pty-count'
import { execCommand } from '../../remote-exec/remote-exec-command'
import { relaySocketNameForInstanceId } from './ssh-relay-instance-id'
import { windowsRelayConnectCommand } from './ssh-relay-windows-launch-command'
import { listRemoteInstallBaseDirsCommand } from '../../../managed-server/install/cleanup/remote-install-gc-listing-command'
import { joinRemotePath, type RemoteHostPlatform } from '../../remote-host/ssh-remote-platform'
import { isNodeRuntimeTarget, NODE_RUNTIME_PIN } from '#shared/node-runtime/node-runtime-pin'
import { orcadNodeRuntimeExecutable } from '#shared/remote-runtime/orcad-distribution/orcad-artifacts'
import {
  nodeRuntimeStoreDir,
  remoteNodeRuntimePresentCommand
} from '../../../managed-server/install/node-runtime/orcad-remote-node-runtime'
import { REMOTE_NODE_RUNTIME_READY } from '../../../managed-server/install/node-runtime/orcad-remote-node-runtime-report'
import { resolveRemoteNodePath } from '../../remote-host/node-toolchain/ssh-remote-node-resolution'

const MAX_CENSUS_PIPES = 32

export async function censusWindowsHostRelays(
  conn: SshConnection,
  args: {
    host: RemoteHostPlatform
    remoteHome: string
    targetId: string
    /** Resolved only when a version directory exists; null when the host has no Node to probe with. */
    nodePath: () => Promise<string | null>
    signal?: AbortSignal
  }
): Promise<HostRelayEndpointCensus> {
  const { host, remoteHome, signal } = args
  const run = (command: string): Promise<string> =>
    execCommand(conn, command, { wrapCommand: false, signal })
  let listing: string
  try {
    listing = await run(
      listRemoteInstallBaseDirsCommand(
        host,
        joinRemotePath(host, remoteHome, RELAY_REMOTE_DIR),
        RELAY_INSTALL_MODEL
      )
    )
  } catch {
    return { verdict: 'unverifiable', count: 0 }
  }
  if (!listing.split('\n').some((line) => line.trim().startsWith('relay-'))) {
    return { verdict: 'none', count: 0 }
  }
  const nodePath = await args.nodePath().catch(() => null)
  if (!nodePath) {
    return { verdict: 'unverifiable', count: 0 }
  }
  const inventory = await run(windowsRelayInventoryCommand(host, nodePath, remoteHome)).then(
    (output) =>
      parseWindowsRelayInventory(
        host,
        remoteHome,
        [relaySocketNameForInstanceId(args.targetId)],
        output
      ),
    () => null
  )
  if (!inventory) {
    return { verdict: 'unverifiable', count: 0 }
  }
  if (inventory.pipes.length > MAX_CENSUS_PIPES) {
    return { verdict: 'unverifiable', count: inventory.pipes.length }
  }
  const unowned = inventory.pipes.filter((pipe) => !inventory.owners.has(pipe.toLowerCase()))
  const foreign =
    unowned.length === 0
      ? new Set<string>()
      : await run(windowsPipeAccessCommand(host, nodePath, remoteHome, unowned)).then(
          windowsPipesNotRunHere,
          () => new Set<string>()
        )
  let live = 0
  let unverifiable = unowned.filter((pipe) => !foreign.has(pipe.toLowerCase())).length
  for (const pipe of inventory.pipes) {
    const owner = inventory.owners.get(pipe.toLowerCase())
    if (!owner) {
      continue
    }
    const ptys = await countRelayPtysOverBridge(
      conn,
      windowsRelayConnectCommand(host, nodePath, owner.dir, pipe, owner.credentialFile),
      signal,
      { wrapCommand: false }
    )
    if (ptys === null) {
      unverifiable += 1
    } else if (ptys > 0) {
      live += 1
    }
  }
  if (live > 0) {
    return { verdict: 'live', count: live }
  }
  return unverifiable > 0
    ? { verdict: 'unverifiable', count: unverifiable }
    : { verdict: 'idle', count: 0 }
}

/** Prefer the host's published pinned relay runtime; fall back to its own Node. */
export async function windowsCensusNodePath(
  conn: SshConnection,
  host: RemoteHostPlatform,
  remoteHome: string,
  signal?: AbortSignal,
  onResolvedNodeMajor?: (major: number) => void
): Promise<string | null> {
  const target = `${host.os}-${host.arch}`
  if (isNodeRuntimeTarget(target)) {
    const runtimeDir = nodeRuntimeStoreDir(
      host,
      joinRemotePath(host, remoteHome, RELAY_REMOTE_DIR),
      target
    )
    const present = await execCommand(conn, remoteNodeRuntimePresentCommand(host, runtimeDir), {
      wrapCommand: false,
      signal
    }).catch(() => '')
    if (present.trim() === REMOTE_NODE_RUNTIME_READY) {
      const pinnedMajor = Number.parseInt(NODE_RUNTIME_PIN.version.split('.')[0]!, 10)
      onResolvedNodeMajor?.(pinnedMajor)
      return joinRemotePath(host, runtimeDir, orcadNodeRuntimeExecutable(target))
    }
  }
  return resolveRemoteNodePath(conn, host, { signal, onResolvedNodeMajor }).catch(() => null)
}
