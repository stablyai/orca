import type { AgentSessionRunDaemon } from '#shared/agent-session/lifecycle/agent-session-run-placement'
import {
  isDaemonRestartInFlight,
  settledDaemonRestart
} from '../daemon/providers/lifecycle/daemon-restart-state'
import { assertProviderSpawnAllowed } from '../host/host-shutdown-state'
import { connectedRelayClient } from './provider-relay-connected-client'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { orcadProviderSpawnAdmission } from '../orcad/host-lifecycle/managed-stop/orcad-stop-terminal-admission'
import type { ManagedProviderProcess } from '../provider-process/managed-provider-process'
import { awaitProviderChildSpawn } from '../provider-process/provider-child'
import {
  listKeptProviderRelays,
  listRetainedDaemonRelays,
  providerRelayMayKeep
} from './provider-relay-launch-inventory'
export { traceProviderRelayLaunchFallback as traceRelayFallback } from './provider-relay-capability-fallback'

/** Desktop and POSIX headless hosts install this; Windows headless and WSL hosts launch chats directly. */
export type ProviderRelayRoute = {
  /** The daemon this app launched or adopted for its own bundle; the only one new chats go to. */
  current: (mode?: 'existing-only') => Promise<DaemonClient | null>
  /** Every daemon generation, so relays kept by an older one are found at launch too. */
  all: () => Promise<DaemonClient[]>
  appVersion: string
  /** The user's native-chat idle stop, read at each attach and detach. */
  idleStopMs: () => number | null
  /** The daemon start is a newer Orca's that this app couldn't connect to (it only relays chats). */
  heldByNewerOrca?: (daemonInstance: string) => boolean
  /** Windows desktop only. A connection refusal can explain a failed reattach, never prove exit. */
  windowsAccessDenied?: (daemon: AgentSessionRunDaemon) => Promise<boolean>
  /** Host compositions opt in when they install their route. */
  admitSpawn?: () => Promise<() => void>
}

let route: ProviderRelayRoute | null = null

export function installProviderRelayRoute(installed: ProviderRelayRoute | null): void {
  route = installed
}

export function providerRelayRoute(): ProviderRelayRoute | null {
  return route
}

export const providerRelayRouteInstalled = (): boolean => route !== null

/** Lists the daemons' kept relays once per launch (again after a daemon that didn't answer). */
export function listProviderRelaysAtLaunch(): Promise<void> {
  const installed = route
  if (!installed) {
    return Promise.resolve()
  }
  scheduleRetainedRelist()
  return listKeptProviderRelays(() => installed.all())
}

const RETAINED_RELIST_MS = 5 * 60_000
let retainedRelist: ReturnType<typeof setTimeout> | null = null

/** Asks for the daemons afresh each time: one can be retained, or reconnect, long after launch. */
function scheduleRetainedRelist(): void {
  retainedRelist ??= setTimeout(() => {
    void relistRetained()
      .catch(() => {})
      .then(() => {
        retainedRelist = null
        if (route) {
          scheduleRetainedRelist()
        }
      })
  }, RETAINED_RELIST_MS)
  retainedRelist.unref?.()
}

async function relistRetained(): Promise<void> {
  await listRetainedDaemonRelays((await route?.all()) ?? [])
}

/** Whether this chat could have an agent kept here; no other chat waits on a daemon. */
export function providerRelayMayKeepChat(provider: string, ownerOnLocalHost: boolean): boolean {
  return route !== null && providerRelayMayKeep(provider, ownerOnLocalHost)
}

export function directProviderSpawnAdmission(): (() => Promise<() => void>) | undefined {
  return route?.admitSpawn ?? orcadProviderSpawnAdmission()
}

export async function currentRelaySpawnClient(
  installed: ProviderRelayRoute,
  mode?: 'existing-only'
): Promise<DaemonClient | null> {
  for (;;) {
    const restart = settledDaemonRestart()
    if (restart) {
      await restart
      continue
    }
    assertProviderSpawnAllowed()
    const client = await connectedRelayClient(await installed.current(mode).catch(() => null))
    if (!isDaemonRestartInFlight()) {
      return client
    }
  }
}

export async function withRelaySpawnAdmission<T>(
  route: ProviderRelayRoute,
  run: () => Promise<T>
): Promise<T> {
  if (!route.admitSpawn) {
    return run()
  }
  const release = await route.admitSpawn()
  try {
    return await run()
  } finally {
    release()
  }
}

export async function spawnWithProviderAdmission(
  admit: (() => Promise<() => void>) | undefined,
  spawn: () => ManagedProviderProcess,
  beforeSpawn?: () => Promise<void>
): Promise<ManagedProviderProcess> {
  const release = admit ? await admit() : undefined
  try {
    if (beforeSpawn) {
      await beforeSpawn()
      assertProviderSpawnAllowed()
    }
    const managed = spawn()
    if (!release) {
      return managed
    }
    void awaitProviderChildSpawn(managed.child).then(release, release)
    return managed
  } catch (error) {
    release?.()
    throw error
  }
}
