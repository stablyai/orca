import { createListenerSet } from '#shared/collections/listener-set'
import type { CustomCliAgentConfig } from '#shared/agent-launch/custom-cli-agents'
import { hasErrorCode } from '#shared/errors/errno-code'
import {
  parseExecutionHostId,
  parseRoutableExecutionHostId
} from '#shared/execution-host/execution-host'
import { hasRecentUserGestureFor } from '@/runtime/rpc/calls/runtime-rpc-background-read'
import { isIdleStopRefusal } from '@/runtime/rpc/compatibility/runtime-compatibility-probe'
import { parseRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  readRuntimeHostStatusEntry,
  runtimeHostStatusEntry
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus,
  type RuntimeEnvironmentStatus
} from '#shared/remote-runtime/host-status/runtime-host-status'
import {
  getRuntimeEnvironmentRevision,
  onRuntimeEnvironmentsRetired,
  onRuntimeEnvironmentRevisionsChanged
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import {
  type AgentLaunchSettingsOwner,
  forgetHostAgentLaunchReads,
  readHostAgentLaunchDefaults,
  subscribeHostAgentLaunchSettings
} from './agent-launch-settings-transport'

export type AgentLaunchPreferences = Readonly<{
  defaultTuiAgent: GlobalSettings['defaultTuiAgent'] | undefined
  disabledTuiAgents: GlobalSettings['disabledTuiAgents'] | undefined
  agentLaunchChoices?: GlobalSettings['agentLaunchChoices']
  agentDefaultArgs?: GlobalSettings['agentDefaultArgs']
  agentPermissionDefault?: GlobalSettings['agentPermissionDefault']
  agentPermissionOverrides?: GlobalSettings['agentPermissionOverrides']
  customCliAgents?: GlobalSettings['customCliAgents']
}>

const AGENT_LAUNCH_PREFERENCE_FIELDS: Record<
  keyof AgentLaunchPreferences & keyof GlobalSettings,
  true
> = {
  defaultTuiAgent: true,
  disabledTuiAgents: true,
  agentLaunchChoices: true,
  agentDefaultArgs: true,
  agentPermissionDefault: true,
  agentPermissionOverrides: true,
  customCliAgents: true
}

// Why: legacy settings.get lifts Goose env bypass into permissions, and Windows shell affects projected userArgs quoting.
const DERIVED_AGENT_LAUNCH_PREFERENCE_SETTINGS_KEYS: readonly (keyof GlobalSettings)[] = [
  'agentDefaultEnv',
  'terminalWindowsShell'
]

const AGENT_LAUNCH_PREFERENCE_SETTINGS_KEYS: ReadonlySet<string> = new Set([
  ...Object.keys(AGENT_LAUNCH_PREFERENCE_FIELDS),
  ...DERIVED_AGENT_LAUNCH_PREFERENCE_SETTINGS_KEYS
])

export function affectsHostAgentLaunchPreferences(keys: readonly string[]): boolean {
  return keys.some((key) => AGENT_LAUNCH_PREFERENCE_SETTINGS_KEYS.has(key))
}

export type Snapshot = AgentLaunchPreferences | 'inherited'
type Resource = {
  key: string
  owner: AgentLaunchSettingsOwner
  answer: Snapshot | null
  stale?: boolean
  snapshot: Snapshot | null
  controller: AbortController | null
  launchTimedOut?: boolean
  warmed?: boolean
  warmAttempted?: boolean
  warmPendingRelay?: boolean
  retry?: ReturnType<typeof setTimeout>
  deadline?: ReturnType<typeof setTimeout>
  holders: Map<() => void, 'observe' | 'launch'>
}

const INHERITED: AgentLaunchPreferences = {
  defaultTuiAgent: null,
  disabledTuiAgents: [],
  agentLaunchChoices: {},
  agentDefaultArgs: {},
  agentPermissionDefault: 'own',
  agentPermissionOverrides: {},
  customCliAgents: []
}
/** True when the host has not stated its preferences (pending, timed out, failed, older server or stale owner). */
export const isInheritedAgentLaunchPreferences = (preferences: AgentLaunchPreferences): boolean =>
  preferences === INHERITED
const FIRST_READ_DEADLINE_MS = 3_000
const EMPTY_CUSTOM_CLI_AGENTS: readonly CustomCliAgentConfig[] = []
const snapshotByEnvironment = new Map<string, Resource>()
const admittedRelays = new Set<string>()
const customCliCatalogListeners = createListenerSet()
let customCliCatalogVersion = 0

function answerCustomCliAgents(
  answer: Snapshot | null
): readonly CustomCliAgentConfig[] | undefined {
  return answer && answer !== 'inherited'
    ? (answer.customCliAgents ?? EMPTY_CUSTOM_CLI_AGENTS)
    : undefined
}

function sameCustomCliDisplay(
  a: readonly CustomCliAgentConfig[] | undefined,
  b: readonly CustomCliAgentConfig[] | undefined
): boolean {
  const left = a ?? []
  const right = b ?? []
  if (left.length !== right.length) {
    return false
  }
  for (let index = 0; index < left.length; index += 1) {
    if (
      left[index].id !== right[index].id ||
      left[index].name !== right[index].name ||
      left[index].iconUrl !== right[index].iconUrl ||
      left[index].iconMonochrome !== right[index].iconMonochrome
    ) {
      return false
    }
  }
  return true
}

function notifyCustomCliCatalogIfChanged(
  previous: readonly CustomCliAgentConfig[] | undefined,
  next: readonly CustomCliAgentConfig[] | undefined
): void {
  if (sameCustomCliDisplay(previous, next)) {
    return
  }
  customCliCatalogVersion += 1
  customCliCatalogListeners.notify()
}

export function hostCustomCliCatalogVersion(): number {
  return customCliCatalogVersion
}

export const subscribeHostCustomCliCatalog = customCliCatalogListeners.subscribe

export function noteAgentLaunchRelayStream(
  id: string,
  state: 'first' | 'resumed' | 'closed'
): void {
  if (state === 'closed') {
    admittedRelays.delete(id)
    return
  }
  admittedRelays.add(id)
  // A resumed stream goes through catch-up. The first lets waiting observers join an explicit launch.
  const entry = snapshotByEnvironment.get(id)
  if (
    state === 'first' &&
    entry &&
    !entry.controller &&
    (entry.holders.size > 0 || (entry.warmPendingRelay && (entry.answer === null || entry.stale)))
  ) {
    if (!current(entry)) {
      forget(id)
      return
    }
    if (entry.warmPendingRelay) {
      entry.warmAttempted = true
      entry.warmPendingRelay = false
    }
    refresh(entry, 'observe')
  }
}
export const current = (entry: Resource): boolean =>
  snapshotByEnvironment.get(entry.owner.environmentId) === entry &&
  getRuntimeEnvironmentRevision(entry.owner.environmentId) === entry.owner.pairingRevision &&
  (lastVerifiedRuntimeStatus(readRuntimeHostStatusEntry(entry.owner.environmentId))?.runtimeId ??
    entry.owner.runtimeId) === entry.owner.runtimeId
const publish = (entry: Resource): void => entry.holders.forEach((_, listener) => listener())
function stop(entry: Resource): void {
  entry.controller?.abort()
  entry.controller = null
  clearTimeout(entry.retry)
  clearTimeout(entry.deadline)
  entry.deadline = undefined
}
function forget(environmentId: string): void {
  const entry = snapshotByEnvironment.get(environmentId)
  if (!entry) {
    return
  }
  const previousCustomCli = answerCustomCliAgents(entry.answer)
  snapshotByEnvironment.delete(environmentId)
  stop(entry)
  publish(entry)
  notifyCustomCliCatalogIfChanged(previousCustomCli, undefined)
}

export function forgetHostAgentLaunchPreferences(ids: Iterable<string>): void {
  for (const id of ids) {
    const parsed = parseExecutionHostId(id)
    forget(parsed?.kind === 'runtime' ? parsed.environmentId : id)
  }
}
onRuntimeEnvironmentsRetired((ids) => ids.forEach(forget))
onRuntimeEnvironmentRevisionsChanged((ids) => ids.forEach(forget))
function settle(entry: Resource, snapshot: Snapshot): void {
  if (!current(entry)) {
    return forget(entry.owner.environmentId)
  }
  entry.snapshot = snapshot
  clearTimeout(entry.deadline)
  entry.deadline = undefined
  publish(entry)
}
const hasLaunch = (entry: Resource): boolean => [...entry.holders.values()].includes('launch')
function hasActiveLaunch(entry: Resource): boolean {
  return hasLaunch(entry) && hasRecentUserGestureFor(entry.owner.environmentId)
}
function refresh(entry: Resource, reason: 'observe' | 'change' | 'launch'): void {
  const id = entry.owner.environmentId
  const relay = !!parseRelayedWslHostEnvironmentId(id)
  const passive = reason !== 'launch' && (relay || !entry.holders.size)
  const admitted = admittedRelays.has(id)
  clearTimeout(entry.retry)
  entry.controller?.abort()
  entry.controller = null
  if (
    (passive && relay && !admitted) ||
    isRuntimeHostContactRevoked(readRuntimeHostStatusEntry(id))
  ) {
    return
  }
  const controller = new AbortController()
  entry.controller = controller
  entry.launchTimedOut = false
  const live = (): boolean => entry.controller === controller
  void readHostAgentLaunchDefaults(entry.owner, controller.signal, passive || undefined).then(
    (defaults) => {
      if (live()) {
        const settings = defaults?.settings
        entry.controller = null
        entry.stale = false
        if (!current(entry)) {
          forget(entry.owner.environmentId)
          return
        }
        const previousCustomCli = answerCustomCliAgents(entry.answer)
        entry.answer = settings
          ? {
              defaultTuiAgent: settings.defaultTuiAgent,
              disabledTuiAgents: settings.disabledTuiAgents,
              agentLaunchChoices: settings.agentLaunchChoices,
              agentDefaultArgs: settings.agentDefaultArgs,
              agentPermissionDefault: settings.agentPermissionDefault,
              agentPermissionOverrides: settings.agentPermissionOverrides,
              customCliAgents: settings.customCliAgents
            }
          : (entry.answer ?? 'inherited')
        settle(entry, entry.answer)
        notifyCustomCliCatalogIfChanged(previousCustomCli, answerCustomCliAgents(entry.answer))
      }
    },
    (error: unknown) => {
      if (live()) {
        entry.controller = null
        // Why: an unheld failure must not cache 'inherited', or later launches stop asking the host.
        if (entry.holders.size) {
          // A launch that joined a passive read can retry a sleeping host while the gesture is live.
          if (
            passive &&
            (isIdleStopRefusal(error) || hasErrorCode(error, 'remote_runtime_unavailable')) &&
            hasActiveLaunch(entry)
          ) {
            return refresh(entry, 'launch')
          }
          if (reason === 'change' || (!admitted && admittedRelays.has(id))) {
            entry.retry = setTimeout(() => retryRefresh(entry), 1000)
          }
          settle(entry, entry.answer ?? 'inherited')
        }
      }
    }
  )
}
export function refreshHostAgentLaunchPreferences(environmentId: string): void {
  const entry = snapshotByEnvironment.get(environmentId)
  if (entry && current(entry)) {
    refresh(entry, 'change')
  }
}

function retryRefresh(entry: Resource): void {
  if (entry.holders.size && current(entry)) {
    refresh(entry, 'observe')
  }
}
function invalidate(owner: AgentLaunchSettingsOwner, retain: boolean): void {
  const entry = snapshotByEnvironment.get(owner.environmentId)
  if (!entry || entry.owner.pairingRevision !== owner.pairingRevision) {
    return
  }
  // Synchronous workspace readers still need the last host answer while New Agent rechecks it.
  entry.stale = true
  entry.warmAttempted = false
  const admitted = admittedRelays.has(owner.environmentId)
  const relay = !!parseRelayedWslHostEnvironmentId(owner.environmentId)
  if (
    entry.holders.size ||
    (retain && (entry.warmed || (entry.answer && entry.answer !== 'inherited')))
  ) {
    if (entry.warmed && relay && !admitted && !entry.holders.size) {
      stop(entry)
      entry.warmPendingRelay = true
    } else {
      if (entry.warmed) {
        entry.warmAttempted = true
        entry.warmPendingRelay = false
      }
      refresh(entry, !admitted && entry.controller && hasActiveLaunch(entry) ? 'launch' : 'change')
    }
    if (!entry.controller && entry.snapshot === null) {
      settle(entry, entry.answer ?? 'inherited')
    }
  } else if (retain) {
    stop(entry)
  } else {
    forget(owner.environmentId)
  }
}
subscribeHostAgentLaunchSettings((owner) => invalidate(owner, false))

export function hostAgentAvailabilityChanged(environmentId: string): void {
  // A read shared with another caller can outlive the preference owner's abort.
  forgetHostAgentLaunchReads(environmentId)
  invalidate({ environmentId, pairingRevision: getRuntimeEnvironmentRevision(environmentId) }, true)
}

export function resource(owner: AgentLaunchSettingsOwner): Resource {
  const key = snapshotKey(owner.environmentId, owner.pairingRevision, owner.runtimeId)
  const previous = snapshotByEnvironment.get(owner.environmentId)
  if (previous?.key === key) {
    return previous
  }
  if (previous) {
    forget(owner.environmentId)
  }
  const entry: Resource = {
    key,
    owner,
    answer: null,
    snapshot: null,
    controller: null,
    holders: new Map()
  }
  snapshotByEnvironment.set(owner.environmentId, entry)
  return entry
}
export function acquire(entry: Resource, listener: () => void, observe: boolean): () => void {
  if (!observe && entry.deadline !== undefined && !hasLaunch(entry)) {
    clearTimeout(entry.deadline)
    entry.deadline = undefined
  }
  entry.holders.set(listener, observe ? 'observe' : 'launch')
  // An explicit launch can wait past the observer deadline, but only once per slow request.
  if (!observe && entry.controller && entry.launchTimedOut) {
    if (entry.snapshot === null) {
      settle(entry, entry.answer ?? 'inherited')
    }
  } else if (!observe && (entry.stale || entry.answer === null) && entry.snapshot !== null) {
    entry.snapshot = null
    publish(entry)
  }
  if (!entry.controller && (observe || entry.snapshot === null)) {
    refresh(entry, observe ? 'observe' : 'launch')
  }
  if (entry.snapshot === null && !entry.controller) {
    settle(entry, entry.answer ?? 'inherited')
  } else if (entry.snapshot === null && entry.deadline === undefined) {
    entry.deadline = setTimeout(() => {
      entry.launchTimedOut ||= hasLaunch(entry)
      settle(entry, entry.answer ?? 'inherited')
    }, FIRST_READ_DEADLINE_MS)
  }
  return () => {
    entry.holders.delete(listener)
    // Same-commit re-acquisition keeps the request and its original first-read deadline.
    queueMicrotask(() => {
      if (!entry.holders.size) {
        // Why: a slow host's late answer must still land so the next launch doesn't wait and auto-pick again.
        clearTimeout(entry.retry)
        clearTimeout(entry.deadline)
        entry.deadline = undefined
        entry.snapshot = entry.answer
      }
    })
  }
}

export function snapshotKey(
  environmentId: string | undefined,
  pairingRevision: number | undefined,
  runtimeId: string | null | undefined
): string {
  return JSON.stringify([environmentId, pairingRevision, runtimeId])
}

export function cachedSnapshot(
  environmentId: string | undefined,
  key: string,
  read: 'snapshot' | 'answer' | 'fresh'
): Snapshot | null {
  const cached = environmentId ? snapshotByEnvironment.get(environmentId) : undefined
  if (cached?.key !== key || (read === 'fresh' && cached.stale)) {
    return null
  }
  return read === 'snapshot' ? (cached.snapshot ?? cached.answer) : cached.answer
}

export function effectiveAgentLaunchPreferences(
  owner: AgentLaunchSettingsOwner | null,
  desktop: AgentLaunchPreferences,
  snapshot: Snapshot | null
): AgentLaunchPreferences {
  if (!owner) {
    return desktop
  }
  const entry = readRuntimeHostStatusEntry(owner.environmentId)
  const status = lastVerifiedRuntimeStatus(entry)
  const currentOwner =
    !isRuntimeHostContactRevoked(entry) &&
    getRuntimeEnvironmentRevision(owner.environmentId) === owner.pairingRevision &&
    (!entry?.snapshot || entry.snapshot.pairingRevision === owner.pairingRevision) &&
    (!owner.runtimeId || !status?.runtimeId || owner.runtimeId === status.runtimeId)
  return currentOwner && snapshot && snapshot !== 'inherited' ? snapshot : INHERITED
}

export function readHostCustomCliAgents(
  executionHostId: string,
  statuses?: ReadonlyMap<string, RuntimeEnvironmentStatus>
): readonly CustomCliAgentConfig[] | undefined {
  const host = parseRoutableExecutionHostId(executionHostId)
  if (host?.kind !== 'runtime') {
    return undefined
  }
  const { environmentId } = host
  const liveStatusEntry = readRuntimeHostStatusEntry(environmentId)
  const statusEntry =
    statuses !== undefined ? runtimeHostStatusEntry(statuses, environmentId) : liveStatusEntry
  if (isRuntimeHostContactRevoked(statusEntry) || isRuntimeHostContactRevoked(liveStatusEntry)) {
    return undefined
  }
  const pairingRevision = getRuntimeEnvironmentRevision(environmentId)
  if (
    (statusEntry?.snapshot && statusEntry.snapshot.pairingRevision !== pairingRevision) ||
    (liveStatusEntry?.snapshot && liveStatusEntry.snapshot.pairingRevision !== pairingRevision)
  ) {
    return undefined
  }
  const liveRuntimeId = lastVerifiedRuntimeStatus(liveStatusEntry)?.runtimeId
  const runtimeId = lastVerifiedRuntimeStatus(statusEntry)?.runtimeId
  if (!runtimeId || (liveRuntimeId && liveRuntimeId !== runtimeId)) {
    return undefined
  }
  const snapshot = cachedSnapshot(
    environmentId,
    snapshotKey(environmentId, pairingRevision, runtimeId),
    'answer'
  )
  return answerCustomCliAgents(snapshot)
}

export function readHostCustomCliAgent(
  agent: string,
  executionHostId: string,
  statuses?: ReadonlyMap<string, RuntimeEnvironmentStatus>
): CustomCliAgentConfig | undefined {
  return readHostCustomCliAgents(executionHostId, statuses)?.find((entry) => entry.id === agent)
}

/** Loads a verified paired host's launch preferences once in the background so custom CLI labels/icons resolve without opening a tab or menu. */
export function warmHostAgentLaunchPreferences(
  environmentId: string,
  runtimeId: string | null | undefined
): void {
  if (!runtimeId) {
    return
  }
  const statusEntry = readRuntimeHostStatusEntry(environmentId)
  if (isRuntimeHostContactRevoked(statusEntry)) {
    return
  }
  const liveRuntimeId = lastVerifiedRuntimeStatus(statusEntry)?.runtimeId
  if (!liveRuntimeId || liveRuntimeId !== runtimeId) {
    return
  }
  const pairingRevision = getRuntimeEnvironmentRevision(environmentId)
  if (statusEntry?.snapshot && statusEntry.snapshot.pairingRevision !== pairingRevision) {
    return
  }
  const entry = resource({ environmentId, pairingRevision, runtimeId })
  entry.warmed = true
  if ((entry.answer !== null && !entry.stale) || entry.controller !== null || entry.warmAttempted) {
    return
  }
  const relay = !!parseRelayedWslHostEnvironmentId(environmentId)
  if (relay && !admittedRelays.has(environmentId)) {
    entry.warmPendingRelay = true
    return
  }
  entry.warmAttempted = true
  entry.warmPendingRelay = false
  refresh(entry, 'observe')
}
