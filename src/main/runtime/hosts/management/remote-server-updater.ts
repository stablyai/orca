import type {
  RemoteServerUpdateInstallMode,
  RemoteServerUpdateInstallOptions,
  RemoteServerUpdateInstallResult,
  RemoteServerUpdaterSnapshot,
  RemoteServerUpdateSupport
} from '#shared/remote-runtime/host-catalog/remote-server-update'
import type { UpdateCheckOptions } from '#shared/updater/update-status-types'

type MaybePromise<T> = T | Promise<T>

/** What a server that updates itself asks about its settings and its work. */
export type RemoteServerUpdateScheduleHost = {
  checksEnabled: () => boolean
  installsEnabled: () => boolean
  delayDays: () => number
  /** Memory only, so an install can ask again in the moment it commits. */
  hasWork: () => boolean
  isQuiet: () => Promise<boolean>
}

type RemoteServerUpdaterAdapter = {
  getSnapshot: (runtimeId: string) => MaybePromise<RemoteServerUpdaterSnapshot>
  check: (
    runtimeId: string,
    options?: UpdateCheckOptions
  ) => MaybePromise<RemoteServerUpdaterSnapshot>
  download: (runtimeId: string) => MaybePromise<RemoteServerUpdaterSnapshot>
  install: (
    runtimeId: string,
    options?: RemoteServerUpdateInstallOptions
  ) => MaybePromise<RemoteServerUpdateInstallResult>
  /** Only a host with no update schedule of its own. */
  startSchedule?: (host: RemoteServerUpdateScheduleHost) => void
  /** Stops admitting operations, cancels the one in flight and resolves once its work has settled. */
  close?: () => Promise<void>
}

let configuredInstallMode: RemoteServerUpdateInstallMode = 'unsupported-headless-serve'
let unavailableReason: Exclude<RemoteServerUpdateSupport['reason'], 'available'> =
  'updater-unavailable'
let unavailableManualOnly = false

const unavailableSnapshot = (runtimeId: string): RemoteServerUpdaterSnapshot => ({
  appVersion: process.env.ORCA_APP_VERSION ?? '0.0.0-dev',
  runtimeId,
  support: {
    installMode: configuredInstallMode,
    automatic: false,
    reason: unavailableReason,
    ...(unavailableManualOnly ? { manualOnly: true as const } : {})
  },
  status: { state: 'idle' }
})

const unconfiguredAdapter: RemoteServerUpdaterAdapter = {
  getSnapshot: unavailableSnapshot,
  check: () => {
    throw new Error('remote_update_manual_required')
  },
  download: () => {
    throw new Error('remote_update_manual_required')
  },
  install: () => {
    throw new Error('remote_update_manual_required')
  }
}

let configured = false
let warnedSnapshotUnavailable = false
let adapter: RemoteServerUpdaterAdapter = unconfiguredAdapter

// Why: shared-worker test files reuse this module, so a launch gate's unavailable reason leaked into later files.
export function resetRemoteServerUpdaterForTests(): void {
  configuredInstallMode = 'unsupported-headless-serve'
  unavailableReason = 'updater-unavailable'
  unavailableManualOnly = false
  configured = false
  warnedSnapshotUnavailable = false
  adapter = unconfiguredAdapter
}

export function setRemoteServerUpdaterUnavailable(
  reason: Exclude<RemoteServerUpdateSupport['reason'], 'available'>,
  options?: { manualOnly?: true }
): void {
  unavailableReason = reason
  unavailableManualOnly = options?.manualOnly === true
}

export function configureRemoteServerUpdater(
  next: RemoteServerUpdaterAdapter,
  installMode: RemoteServerUpdateInstallMode,
  advertisesCapability = true
): void {
  adapter = next
  configuredInstallMode = installMode
  configured = advertisesCapability
}

/** A server with no window finds new releases by itself, so a client that only reads its status is offered them. */
export function startRemoteServerUpdateSchedule(host: RemoteServerUpdateScheduleHost): void {
  adapter.startSchedule?.(host)
}

/** Host shutdown joins the updater's in-flight work here; a host whose updater owns none resolves at once. */
export async function closeRemoteServerUpdater(): Promise<void> {
  await adapter.close?.()
}

// Why: a host without an enabled updater must not advertise updater.remote-control.v1 or updater.pinned-version.v1.
export function isRemoteServerUpdaterConfigured(): boolean {
  return configured
}

// Why: status.get and updater.getStatus await this; an updater that fails to load (#53031) must degrade to unavailable, not fail them.
export async function getRemoteServerUpdaterSnapshot(
  runtimeId: string
): Promise<RemoteServerUpdaterSnapshot> {
  try {
    return await adapter.getSnapshot(runtimeId)
  } catch (error) {
    // Why: the updater import rejection is cached, so this would repeat on every status read until restart.
    if (!warnedSnapshotUnavailable) {
      warnedSnapshotUnavailable = true
      console.warn('[updater] updater snapshot unavailable:', error)
    }
    return unavailableSnapshot(runtimeId)
  }
}

export async function checkRemoteServerUpdater(
  runtimeId: string,
  options?: UpdateCheckOptions
): Promise<RemoteServerUpdaterSnapshot> {
  return options ? await adapter.check(runtimeId, options) : await adapter.check(runtimeId)
}

export async function downloadRemoteServerUpdater(
  runtimeId: string
): Promise<RemoteServerUpdaterSnapshot> {
  return await adapter.download(runtimeId)
}

export async function installRemoteServerUpdater(
  runtimeId: string,
  options?: RemoteServerUpdateInstallOptions
): Promise<RemoteServerUpdateInstallResult> {
  return options ? await adapter.install(runtimeId, options) : await adapter.install(runtimeId)
}
