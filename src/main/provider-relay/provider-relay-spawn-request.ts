import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { daemonRuntimeDirFor } from '../daemon/endpoint/publication/daemon-runtime-dir'
import { restrictWindowsDirectoryAsync } from '../../shared/secure-storage/secure-path-windows-acl'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import type { ProviderRelaySpawnSpec } from '../daemon/protocol/daemon-provider-relay-protocol'
import {
  resolveProviderChildEnv,
  type ProviderProcessLaunch
} from '../provider-process/provider-process-launch'
import { processEnvWithoutAgentSession } from '../../shared/agent-launch/startup/parent-agent-session-env'
import {
  packagedLinuxProviderExecPath,
  resolveProviderExecPath
} from '../provider-process/provider-exec-path'
import { resolveAppImageGenerationDaemonLaunch } from '../daemon/executable-host/linux/daemon-appimage-generation-launch'
import { getDaemonEntryPath } from '../daemon/launch/daemon-launch-paths'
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
  // A daemon kept from another bundle relays too, when it speaks the relay protocol. Without kept
  // state a reattach would have nothing to restore, so such a launch goes as today.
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
  return {
    command: launch.command,
    ...relayResources(launch.args),
    cwd: launch.cwd,
    env,
    appVersion,
    ...(identity.entryPath ? { entryPath: identity.entryPath } : {}),
    ...(exclusive ? { exclusive } : {})
  }
}

function usableGenerationFile(file: string, mode: number): boolean {
  try {
    accessSync(file, mode)
    return statSync(file).isFile() && realpathSync(file) === file
  } catch {
    return false
  }
}

// A relay can outlive the window's FUSE mount, even when its daemon is from another release.
function relayResources(args: string[]) {
  const result = { args, ownerExecutable: resolveProviderExecPath() }
  if (process.platform !== 'linux' || !process.env.APPIMAGE || !getAppEnvironment().isPackaged()) {
    return result
  }
  const generation = resolveAppImageGenerationDaemonLaunch({
    entryPath: getDaemonEntryPath(),
    appVersion: getAppEnvironment().getVersion()
  })
  if (!generation || !('launch' in generation)) {
    return result
  }
  const resources = join(generation.launch.generationRoot, 'resources')
  const owner = packagedLinuxProviderExecPath(resources)
  if (usableGenerationFile(owner, constants.X_OK)) {
    result.ownerExecutable = owner
  }
  const mounted = join(process.resourcesPath, 'native-chat-visuals')
  const plugin = join(resources, 'native-chat-visuals')
  if (
    (args.includes(mounted) || args.includes(`--plugin-dir=${mounted}`)) &&
    usableGenerationFile(join(plugin, '.claude-plugin/plugin.json'), constants.R_OK) &&
    usableGenerationFile(join(plugin, 'skills/orca-chat-visuals/SKILL.md'), constants.R_OK)
  ) {
    result.args = args.map((arg, i) => {
      if (arg === mounted && args[i - 1] === '--plugin-dir') {
        return plugin
      }
      return arg === `--plugin-dir=${mounted}` ? `--plugin-dir=${plugin}` : arg
    })
  }
  return result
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
