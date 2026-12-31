import { hasErrorCode } from '#shared/errors/errno-code'
import { hasRecentUserGestureFor } from '@/runtime/rpc/calls/runtime-rpc-background-read'
import { isIdleStopRefusal } from '@/runtime/rpc/compatibility/runtime-compatibility-probe'
import { parseRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { NativeChatDefaultSettings } from '#shared/agent-launch/choices/structured-native-chat-launch-route'
import type { HostAgentSurfacePreference } from '#shared/agent-launch/choices/agent-launch-settings'
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus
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
  /** The target host's own Chat/CLI defaults. Undefined when the host predates them. */
  nativeChatDefaults?: NativeChatDefaultSettings | null
}>
export type Snapshot = AgentLaunchPreferences | 'inherited'
type Resource = {
  key: string
  owner: AgentLaunchSettingsOwner
  answer: Snapshot | null
  surface: HostAgentSurfacePreference
  trustedSurface?: NativeChatDefaultSettings | null
  stale?: boolean
  snapshot: Snapshot | null
  controller: AbortController | null
  launchTimedOut?: boolean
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
const snapshotByEnvironment = new Map<string, Resource>()
const admittedRelays = new Set<string>()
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
  if (state === 'first' && entry?.holders.size && !entry.controller) {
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
  snapshotByEnvironment.delete(environmentId)
  stop(entry)
  publish(entry)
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
function trustedSurface(entry: Resource): HostAgentSurfacePreference {
  if (entry.trustedSurface === null || entry.surface.state === 'no-choice') {
    return { state: 'no-choice' }
  }
  return entry.trustedSurface
    ? { state: 'value', value: entry.trustedSurface }
    : { state: 'unavailable' }
}
function settleRead(entry: Resource, allowPending: boolean): void {
  if (
    !allowPending &&
    !entry.controller &&
    entry.surface.state === 'pending' &&
    entry.trustedSurface !== undefined
  ) {
    entry.surface = trustedSurface(entry)
  }
  settle(entry, entry.answer ?? 'inherited')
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
    entry.surface = trustedSurface(entry)
    settleRead(entry, false)
    return
  }
  const controller = new AbortController()
  entry.controller = controller
  entry.surface = { state: 'pending' }
  entry.launchTimedOut = false
  publish(entry)
  const live = (): boolean => entry.controller === controller
  void readHostAgentLaunchDefaults(
    entry.owner,
    controller.signal,
    passive || undefined,
    (progress) => {
      if (!live()) {
        return
      }
      entry.stale = false
      entry.answer = {
        defaultTuiAgent: progress.settings.defaultTuiAgent,
        disabledTuiAgents: progress.settings.disabledTuiAgents,
        agentLaunchChoices: progress.settings.agentLaunchChoices,
        agentDefaultArgs: progress.settings.agentDefaultArgs,
        agentPermissionDefault: progress.settings.agentPermissionDefault,
        agentPermissionOverrides: progress.settings.agentPermissionOverrides,
        customCliAgents: progress.settings.customCliAgents,
        nativeChatDefaults: progress.settings.nativeChatDefaults
      }
      entry.surface = progress.surface
      settleRead(entry, true)
    }
  ).then(
    (defaults) => {
      if (live()) {
        entry.controller = null
        entry.stale = false
        if (defaults) {
          const surface =
            defaults.surface.state === 'unavailable' && entry.trustedSurface !== undefined
              ? trustedSurface(entry)
              : defaults.surface
          if (surface.state === 'value') {
            entry.trustedSurface = surface.value
          } else if (surface.state === 'no-choice') {
            entry.trustedSurface = null
          }
          entry.answer = {
            defaultTuiAgent: defaults.settings.defaultTuiAgent,
            disabledTuiAgents: defaults.settings.disabledTuiAgents,
            agentLaunchChoices: defaults.settings.agentLaunchChoices,
            agentDefaultArgs: defaults.settings.agentDefaultArgs,
            agentPermissionDefault: defaults.settings.agentPermissionDefault,
            agentPermissionOverrides: defaults.settings.agentPermissionOverrides,
            customCliAgents: defaults.settings.customCliAgents,
            nativeChatDefaults:
              surface.state === 'value' ? surface.value : defaults.settings.nativeChatDefaults
          }
          entry.surface = surface
        } else {
          entry.answer ??= 'inherited'
          entry.surface =
            entry.trustedSurface === undefined ? { state: 'unavailable' } : trustedSurface(entry)
        }
        settleRead(entry, false)
      }
    },
    (error: unknown) => {
      if (live()) {
        entry.controller = null
        entry.surface =
          entry.trustedSurface === undefined ? { state: 'unavailable' } : trustedSurface(entry)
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
          settleRead(entry, false)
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
  const admitted = admittedRelays.has(owner.environmentId)
  if (entry.holders.size || (retain && entry.answer && entry.answer !== 'inherited')) {
    refresh(entry, !admitted && entry.controller && hasActiveLaunch(entry) ? 'launch' : 'change')
    if (!entry.controller && entry.snapshot === null) {
      settleRead(entry, false)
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
    surface: { state: 'pending' },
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
      settleRead(entry, false)
    }
  } else if (!observe && (entry.stale || entry.answer === null) && entry.snapshot !== null) {
    entry.snapshot = null
    publish(entry)
  }
  const needsRead = observe
    ? entry.stale || entry.answer === null || entry.surface.state === 'pending'
    : entry.snapshot === null
  if (!entry.controller && needsRead) {
    refresh(entry, observe ? 'observe' : 'launch')
  }
  if (entry.snapshot === null && !entry.controller) {
    settleRead(entry, false)
  } else if (entry.snapshot === null && entry.deadline === undefined) {
    entry.deadline = setTimeout(() => {
      entry.launchTimedOut ||= hasLaunch(entry)
      settleRead(entry, false)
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

export function cachedHostSurfacePreference(
  environmentId: string | undefined,
  key: string
): HostAgentSurfacePreference | null {
  const cached = environmentId ? snapshotByEnvironment.get(environmentId) : undefined
  return cached?.key === key ? cached.surface : null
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
