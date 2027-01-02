import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { daemonRuntimeDirFor } from '../daemon/endpoint/publication/daemon-runtime-dir'
import { restrictWindowsDirectoryAsync } from '#shared/secure-storage/secure-path-windows-acl'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { ProviderRelaySpawnSpec } from '../daemon/protocol/daemon-provider-relay-protocol'
import {
  resolveProviderChildEnv,
  type ProviderProcessLaunch
} from '../provider-process/provider-process-launch'
import { processEnvWithoutAgentSession } from '#shared/agent-launch/startup/parent-agent-session-env'
import { resolveProviderExecPath } from '../provider-process/provider-exec-path'
import { collectExplicitEnvKeys } from '../storage-admission'
import { inspectMacProcessCodeIdentity } from '../daemon/executable-host/macos/daemon-mac-code-identity'
import type { ProviderRelayLaunch } from './provider-relay-launch'
import {
  missingProviderRelayCapability,
  traceProviderRelayCapabilityFallback,
  traceProviderRelayLaunchFallback
} from './provider-relay-capability-fallback'

export async function prepareProviderRelaySpawn(
  launch: ProviderProcessLaunch,
  client: DaemonClient | null,
  appVersion: ProviderRelaySpawnSpec['appVersion'],
  relay: ProviderRelayLaunch
) {
  const spec = client && providerRelaySpawnSpec(launch, client, appVersion, relay)
  if (!client || !spec) {
    return traceProviderRelayLaunchFallback(client ? 'no relay spec' : 'no daemon client')
  }
  if (!(await daemonMayRelayIn(client, spec.cwd, relay.servesManyFolders === true))) {
    return traceProviderRelayLaunchFallback('daemon may not relay in this folder')
  }
  if (
    process.platform === 'linux' &&
    process.env.APPIMAGE &&
    process.resourcesPath &&
    getAppEnvironment().isPackaged()
  ) {
    const { applyAppImageProviderResources } = await import('./appimage-provider-resources')
    await applyAppImageProviderResources(spec, getAppEnvironment().getVersion())
  }
  const identity = client.getDaemonIdentity()
  if (!relay.beforeSpawn) {
    return { spec, identity, client }
  }
  if (!identity?.launchNonce) {
    return traceProviderRelayLaunchFallback('daemon start unavailable')
  }
  const preparedSpec = await relay.beforeSpawn(spec, identity, client)
  return preparedSpec
    ? { spec: preparedSpec, identity, client }
    : traceProviderRelayLaunchFallback('daemon cannot fence a pending spawn')
}

/** What the daemon is asked to spawn for a chat's agent; null where it can't relay. */
export function providerRelaySpawnSpec(
  launch: ProviderProcessLaunch,
  client: DaemonClient,
  appVersion: ProviderRelaySpawnSpec['appVersion'],
  {
    inheritedEnv,
    keep,
    exclusive
  }: { inheritedEnv?: Record<string, string>; keep?: unknown; exclusive?: true } = {}
): ProviderRelaySpawnSpec | null {
  const identity = client.getDaemonIdentity()
  // A daemon kept from another bundle relays too, when it speaks the relay protocol. If it cannot
  // keep the state a launch asks for, a reattach could restore nothing, so that launch is not relayed.
  const missing = missingProviderRelayCapability(identity, keep !== undefined)
  if (!identity || missing) {
    traceProviderRelayCapabilityFallback(identity, missing ?? 'providerRelay')
    return null
  }
  if (!launch.cwd) {
    return null
  }
  const env: Record<string, string> = {}
  const resolved = resolveProviderChildEnv(
    launch,
    inheritedEnv ?? processEnvWithoutAgentSession(process.platform)
  )
  for (const [key, value] of Object.entries(resolved)) {
    if (value !== undefined) {
      env[key] = value
    }
  }
  const explicitEnvKeys =
    launch.explicitEnvKeys !== undefined
      ? [...launch.explicitEnvKeys]
      : collectExplicitEnvKeys(launch.env, launch.envToDelete)
  return {
    command: launch.command,
    args: launch.args,
    cwd: launch.cwd,
    env,
    explicitEnvKeys,
    ownerExecutable: resolveProviderExecPath(),
    appVersion,
    ...(identity.entryPath ? { entryPath: identity.entryPath } : {}),
    ...(exclusive ? { exclusive } : {})
  }
}

/**
 * On macOS the daemon may lack permission for the chat's folder; only a readable one relays. An
 * agent serving several chats' folders (`anyFolder`) can't be probed for each, so its daemon must
 * also run a bundle that still resolves: an updated app's older daemon may read home but not a
 * protected worktree its chats use. On Windows only an owner-only relay folder relays, since the
 * daemon keeps agent output there.
 */
export async function daemonMayRelayIn(
  client: DaemonClient,
  cwd: string,
  anyFolder = false
): Promise<boolean> {
  if (process.platform === 'win32') {
    return windowsRelayFolderPrivate()
  }
  if (process.platform !== 'darwin') {
    return true
  }
  if (anyFolder) {
    const image = await inspectMacProcessCodeIdentity(client.getDaemonIdentity()?.pid)
    if (image.identity !== 'resolved' && image.identity !== 'parked') {
      return false
    }
  }
  try {
    const reply = await client.request<{ outcome?: unknown } | null>(
      'probeProviderCwd',
      { cwd },
      1_500
    )
    return reply?.outcome === 'ok'
  } catch {
    return false
  }
}

let windowsRelayFolder: Promise<boolean> | null = null

/** The daemon host carries no ACL addon, so the app makes the relay folder owner-only for it; a
 *  failure retries at the next launch. */
function windowsRelayFolderPrivate(): Promise<boolean> {
  windowsRelayFolder ??= (async () => {
    const runtimeDir = daemonRuntimeDirFor(getAppEnvironment().getPath('userData'))
    const directory = join(runtimeDir, 'chat-relay')
    await mkdir(directory, { recursive: true })
    return restrictWindowsDirectoryAsync(directory)
  })()
    .catch(() => false)
    .then((owned) => {
      if (!owned) {
        windowsRelayFolder = null
      }
      return owned
    })
  return windowsRelayFolder
}
