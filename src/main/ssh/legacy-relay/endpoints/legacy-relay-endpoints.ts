/** List this target's legacy sockets/pipes and their own bridge commands without changing them; other desktops hash different target ids. COMPAT(legacy-relay-bridge): revisit 2027-01-15. */
import type { SshConnection } from '../../connection/ssh-connection'
import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'
import { RELAY_REMOTE_DIR } from '../../../managed-server/install/remote-install-root'
import { ORCAD_NODE_RUNTIME_DIR_PREFIX } from '../../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import {
  NODE_RUNTIME_ASSETS,
  NODE_RUNTIME_COMPAT_ASSETS,
  NODE_RUNTIME_PIN
} from '../../../../shared/node-runtime/node-runtime-pin'
import { SHORT_RELAY_SOCKET_DIR_PREFIX } from './relay-socket-path-limit'
import { execCommand } from '../../remote-exec/remote-exec-command'
import { readRelayDaemonRuntimes } from './ssh-relay-endpoint-runtime'
import { relaySocketNameForInstanceId } from './ssh-relay-instance-id'
import { probeRelayEndpointIncumbent } from './ssh-relay-endpoint-incumbent'
import { readRemoteHomeCommand } from '../../remote-exec/ssh-remote-commands'
import { resolveRemoteNodePath } from '../../remote-host/node-toolchain/ssh-remote-node-resolution'
import { detectRemoteHostPlatform } from '../../remote-host/ssh-remote-platform-detection'
import {
  isWindowsRemoteHost,
  normalizeRemoteHome,
  validateRemoteHome,
  type RemoteHostPlatform
} from '../../remote-host/ssh-remote-platform'
import {
  parseWindowsRelayInventory,
  windowsRelayInventoryCommand
} from './ssh-host-relay-windows-inventory'
import { windowsCensusNodePath } from './ssh-host-relay-windows-census'
import { windowsRelayConnectCommand } from './ssh-relay-windows-launch-command'

const MAX_ENDPOINTS = 32
const PINNED_NODE_MAJOR = Number.parseInt(NODE_RUNTIME_PIN.version.split('.')[0]!, 10)
// v1.4.224 (last relay release) shipped Node 24.21.0 before the current pin; map its executable hashes too.
const LEGACY_PINNED_NODE_24_HASHES = [
  'e4b5a3af0e05c75de2eae013904145f40fe7fc2a6e6f17510128bf45cca4e79b',
  '7abcf39bd37ab251015337ff75304d7555f0d8e88c6e0fbf04bce8ce34636f49',
  '0f8949d1028f6d61506b2d5bc57e7e6fe893d7b1997509b7847294fc9c616584',
  '7fde7b8afa198da66257f42ee2001d874c7355631e6d1579a5fb5ef1f246df4c',
  'fa2789559dbc3603794a229877c244d1c0d06625c124631611ca4e13eac765be',
  '2cd83acecc7693ce96bcb4e292ff4c80461b7490028a002abe5a28ac9892bc29',
  'dff59da18b6ffe1bf1ca99e1d2af4906080c481740619f5b5098c0fca28bd9b7',
  'ba4e6d110e8c1592a1ecd390f6b05f3da124b13871a5be62b341a07a853c6c32',
  '1e75c95b1af4ec41e83d75816856b205f00c9427fd7d2dadd81472b38ff53d2c'
] as const
const PINNED_NODE_MAJOR_BY_DIR = new Map<string, number>([
  ...LEGACY_PINNED_NODE_24_HASHES.map(
    (sha) => [`${ORCAD_NODE_RUNTIME_DIR_PREFIX}${sha}`, 24] as const
  ),
  ...[...Object.values(NODE_RUNTIME_ASSETS), ...Object.values(NODE_RUNTIME_COMPAT_ASSETS)].map(
    (asset) =>
      [`${ORCAD_NODE_RUNTIME_DIR_PREFIX}${asset.executableSha256}`, PINNED_NODE_MAJOR] as const
  )
])

export type LegacyRelayEndpoint = {
  endpoint: string
  /** Null when no Node runtime is available for this relay's own bridge. */
  connectCommand: string | null
  /** POSIX commands run through the login-shell wrapper; Windows PowerShell commands do not. */
  wrapCommand: boolean
  host: RemoteHostPlatform
  nodePath: string | null
  /** Node major already known for this endpoint's own runtime without extra probes. */
  nodeMajor?: number
}

export type LegacyRelayEndpointListing =
  | {
      kind: 'listed'
      endpoints: LegacyRelayEndpoint[]
      /** False when a relay may run that no endpoint here accounts for, so absence proves nothing. */
      exhaustive: boolean
    }
  | { kind: 'unverifiable' }

export function legacyRelayEndpointListCommand(remoteHome: string, sockName: string): string {
  const name = quotePosixShell(sockName)
  return [
    `base=${quotePosixShell(`${remoteHome}/${RELAY_REMOTE_DIR}`)}`,
    `short_base="${SHORT_RELAY_SOCKET_DIR_PREFIX}$(id -u 2>/dev/null)"`,
    `for sock in "$base"/relay-*/${name} "$short_base"/relay-*/${name}; do`,
    '  [ -S "$sock" ] && printf \'%s\\n\' "$sock"',
    'done',
    'true'
  ].join('\n')
}

/** Use the relay's own version/hash. Short /tmp sockets still keep relay.js and credentials in the matching ~/.orca-remote/relay-<version>/. */
export function posixLegacyRelayConnectCommand(
  remoteHome: string,
  nodePath: string,
  sockPath: string
): string | null {
  const slash = sockPath.lastIndexOf('/')
  const sockDir = sockPath.slice(0, slash)
  const versionDir = sockDir.slice(sockDir.lastIndexOf('/') + 1)
  const sockName = sockPath.slice(slash + 1)
  if (slash <= 0 || !versionDir.startsWith('relay-') || !sockName) {
    return null
  }
  const relayDir = `${remoteHome}/${RELAY_REMOTE_DIR}/${versionDir}`
  return (
    `cd ${quotePosixShell(relayDir)} && ${quotePosixShell(nodePath)} relay.js --connect ` +
    `--sock-path ${quotePosixShell(sockPath)} ` +
    `--credential-file ${quotePosixShell(`${relayDir}/${sockName}.credential`)}`
  )
}

export async function listLegacyRelayEndpoints(
  conn: SshConnection,
  targetId: string,
  signal?: AbortSignal
): Promise<LegacyRelayEndpointListing> {
  try {
    const host = await detectRemoteHostPlatform(conn, { signal })
    if (!host) {
      return { kind: 'unverifiable' }
    }
    const windows = isWindowsRemoteHost(host)
    const remoteHome = normalizeRemoteHome(
      await execCommand(conn, readRemoteHomeCommand(host), { signal, wrapCommand: !windows }),
      host
    )
    if (!validateRemoteHome(remoteHome, host)) {
      return { kind: 'unverifiable' }
    }
    const sockName = relaySocketNameForInstanceId(targetId)
    return windows
      ? await listWindowsEndpoints(conn, host, remoteHome, sockName, signal)
      : await listPosixEndpoints(conn, host, remoteHome, sockName, signal)
  } catch {
    return { kind: 'unverifiable' }
  }
}

function pinnedNodeMajorForPath(nodePath: string): number | undefined {
  for (const segment of nodePath.split('/')) {
    const major = PINNED_NODE_MAJOR_BY_DIR.get(segment)
    if (major !== undefined) {
      return major
    }
  }
  return undefined
}

async function listPosixEndpoints(
  conn: SshConnection,
  host: RemoteHostPlatform,
  remoteHome: string,
  sockName: string,
  signal: AbortSignal | undefined
): Promise<LegacyRelayEndpointListing> {
  const listing = await execCommand(conn, legacyRelayEndpointListCommand(remoteHome, sockName), {
    signal,
    wrapCommand: true
  })
  const sockets = listing
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('/'))
  if (sockets.length > MAX_ENDPOINTS) {
    return { kind: 'unverifiable' }
  }
  if (sockets.length === 0) {
    return { kind: 'listed', endpoints: [], exhaustive: true }
  }
  // Use each daemon's runtime; a dead socket may use any available Node.
  const runtimes = await readRelayDaemonRuntimes(conn, signal)
  let fallback: Promise<{ nodePath: string | null; nodeMajor?: number }> | undefined
  const endpoints: LegacyRelayEndpoint[] = []
  for (const sockPath of sockets) {
    const daemonRuntime = runtimes.get(sockPath)
    let nodePath: string | null
    let nodeMajor: number | undefined
    if (daemonRuntime) {
      nodePath = daemonRuntime
      nodeMajor = pinnedNodeMajorForPath(daemonRuntime)
    } else {
      const resolved = await (fallback ??= (async () => {
        let resolvedMajor: number | undefined
        const resolvedPath = await resolveRemoteNodePath(conn, host, {
          signal,
          onResolvedNodeMajor: (major) => {
            resolvedMajor = major
          }
        }).catch(() => null)
        return { nodePath: resolvedPath, nodeMajor: resolvedMajor }
      })())
      nodePath = resolved.nodePath
      nodeMajor = resolved.nodeMajor
    }
    endpoints.push({
      endpoint: sockPath,
      connectCommand: nodePath
        ? posixLegacyRelayConnectCommand(remoteHome, nodePath, sockPath)
        : null,
      wrapCommand: true,
      host,
      nodePath,
      ...(nodeMajor === undefined ? {} : { nodeMajor })
    })
  }
  if (fallback) {
    const resolved = await fallback
    if (resolved.nodePath && resolved.nodeMajor !== undefined) {
      for (const ep of endpoints) {
        if (ep.nodeMajor === undefined && ep.nodePath === resolved.nodePath) {
          ep.nodeMajor = resolved.nodeMajor
        }
      }
    }
  }
  return { kind: 'listed', endpoints, exhaustive: true }
}

/** Map pipes to this account through its version directories; pipes have no inode to list. */
async function listWindowsEndpoints(
  conn: SshConnection,
  host: RemoteHostPlatform,
  remoteHome: string,
  sockName: string,
  signal: AbortSignal | undefined
): Promise<LegacyRelayEndpointListing> {
  let nodeMajor: number | undefined
  const nodePath = await windowsCensusNodePath(conn, host, remoteHome, signal, (major) => {
    nodeMajor = major
  })
  if (!nodePath) {
    return { kind: 'unverifiable' }
  }
  const inventory = parseWindowsRelayInventory(
    host,
    remoteHome,
    [sockName],
    await execCommand(conn, windowsRelayInventoryCommand(host, nodePath, remoteHome), {
      signal,
      wrapCommand: false
    })
  )
  if (!inventory || inventory.pipes.length > MAX_ENDPOINTS) {
    return { kind: 'unverifiable' }
  }
  const credentialName = `${sockName}.credential`.toLowerCase()
  const endpoints: LegacyRelayEndpoint[] = []
  // Unmapped pipes may still belong to this account, so absence cannot prove exit.
  let exhaustive = true
  for (const pipe of inventory.pipes) {
    const owner = inventory.owners.get(pipe.toLowerCase())
    if (!owner) {
      exhaustive = false
      continue
    }
    if (!owner.credentialFile.toLowerCase().endsWith(credentialName)) {
      continue
    }
    endpoints.push({
      endpoint: pipe,
      connectCommand: windowsRelayConnectCommand(
        host,
        nodePath,
        owner.dir,
        pipe,
        owner.credentialFile
      ),
      wrapCommand: false,
      host,
      nodePath,
      ...(nodeMajor === undefined ? {} : { nodeMajor })
    })
  }
  return { kind: 'listed', endpoints, exhaustive }
}

/** Proven POSIX exit requires refused connect, complete no-holder evidence and local storage; Windows pipes remain unverifiable. */
export async function posixEndpointExited(
  conn: SshConnection,
  endpoint: LegacyRelayEndpoint
): Promise<boolean> {
  if (isWindowsRemoteHost(endpoint.host) || !endpoint.nodePath) {
    return false
  }
  const incumbent = await probeRelayEndpointIncumbent(
    conn,
    endpoint.host,
    endpoint.nodePath,
    endpoint.endpoint
  )
  return incumbent.verdict === 'exited'
}
