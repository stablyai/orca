import { isRelayedHostCatchUpRead } from '@/runtime/rpc/calls/runtime-rpc-background-read'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { migrateAgentPermissionChoice } from '#shared/agent-launch/permissions/tui-agent-permission-lift'
import { normalizeDefaultTuiAgent } from '#shared/agent-launch/catalog/tui-agent-selection'
import { usableAgentPickerDefaultSettings } from '#shared/agent-launch/picker/agent-launch-picker-defaults'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import { AGENT_SESSION_PERMISSION_OWN_RUNTIME_CAPABILITY } from '#shared/agent-session/options/permissions/agent-session-permission-modes-capability'
import type {
  AgentLaunchSettings,
  AgentLaunchSettingsMutation,
  AgentLaunchSettingsSource,
  HostAgentSurfacePreference
} from '#shared/agent-launch/choices/agent-launch-settings'
import { projectHostAgentSurfacePreference } from '#shared/agent-launch/choices/agent-launch-settings'
import {
  AGENT_LAUNCH_AUTO_PERMISSIONS_CAPABILITY,
  AGENT_LAUNCH_NATIVE_CHAT_PERMISSIONS_CAPABILITY,
  AGENT_LAUNCH_PERMISSION_CHOICE_CAPABILITY,
  AGENT_LAUNCH_SETTINGS_CAPABILITY,
  AGENT_LAUNCH_CHOICES_CAPABILITY
} from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'

export type AgentLaunchSettingsOwner = {
  environmentId: string
  pairingRevision?: number
  runtimeId?: string
}

type HostAgentLaunchDefaults = {
  settings: AgentLaunchSettingsSource
  structuredKnown: boolean
  surface: HostAgentSurfacePreference
}

type HostAgentLaunchProgress = {
  settings: AgentLaunchSettingsSource
  surface: HostAgentSurfacePreference
}

type SettingsListener = (
  owner: AgentLaunchSettingsOwner,
  mutation?: AgentLaunchSettingsMutation
) => void
const settingsListeners = new Set<SettingsListener>()

export function subscribeHostAgentLaunchSettings(listener: SettingsListener): () => void {
  settingsListeners.add(listener)
  return () => {
    settingsListeners.delete(listener)
  }
}

type InFlightLaunchSettingsRead = {
  environmentId: string
  promise: Promise<AgentLaunchSettings | null>
  abort: AbortController
  callers: number
}

const inFlightLaunchSettingsReads = new Map<string, InFlightLaunchSettingsRead>()

export function forgetHostAgentLaunchReads(environmentId: string): void {
  for (const [key, entry] of inFlightLaunchSettingsReads) {
    if (entry.environmentId === environmentId) {
      inFlightLaunchSettingsReads.delete(key)
    }
  }
}

function launchSettingsOwnerKey(owner: AgentLaunchSettingsOwner): string {
  return JSON.stringify([owner.environmentId, owner.pairingRevision, owner.runtimeId])
}

async function fetchHostAgentLaunchSettings(
  owner: AgentLaunchSettingsOwner,
  signal: AbortSignal,
  background: boolean
): Promise<AgentLaunchSettings | null> {
  if (
    !(await runtimeEnvironmentSupportsCapability(
      owner.environmentId,
      AGENT_LAUNCH_SETTINGS_CAPABILITY,
      15_000,
      signal,
      background
    ))
  ) {
    return null
  }
  // A caller that left while the capability was checked sends nothing.
  signal.throwIfAborted()
  const result = await callRuntimeRpc(
    { kind: 'environment', environmentId: owner.environmentId },
    'settings.getAgentLaunch',
    undefined,
    {
      expectedEnvironmentPairingRevision: owner.pairingRevision,
      ...(owner.runtimeId ? { expectedEnvironmentRuntimeId: owner.runtimeId } : {}),
      signal,
      background,
      timeoutMs: 15_000
    }
  )
  return result.settings
}

export function readHostAgentLaunchSettings(
  owner: AgentLaunchSettingsOwner,
  signal?: AbortSignal,
  background = isRelayedHostCatchUpRead(owner.environmentId, 'settings.getAgentLaunch')
): Promise<AgentLaunchSettings | null> {
  if (signal?.aborted) {
    return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
  }
  const key = launchSettingsOwnerKey(owner)
  let shared = inFlightLaunchSettingsReads.get(key)
  if (!shared) {
    const abort = new AbortController()
    const created: InFlightLaunchSettingsRead = {
      environmentId: owner.environmentId,
      promise: fetchHostAgentLaunchSettings(owner, abort.signal, background),
      abort,
      callers: 0
    }
    const clear = (): void => {
      if (inFlightLaunchSettingsReads.get(key) === created) {
        inFlightLaunchSettingsReads.delete(key)
      }
    }
    created.promise.then(clear, clear)
    inFlightLaunchSettingsReads.set(key, created)
    shared = created
  }
  const active = shared
  active.callers += 1
  if (!signal) {
    return active.promise
  }
  return new Promise<AgentLaunchSettings | null>((resolve, reject) => {
    let settled = false
    const onAbort = (): void => {
      if (settled) {
        return
      }
      settled = true
      active.callers -= 1
      if (active.callers <= 0) {
        if (inFlightLaunchSettingsReads.get(key) === active) {
          inFlightLaunchSettingsReads.delete(key)
        }
        active.abort.abort()
      }
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    active.promise.then(
      (value) => {
        if (settled) {
          return
        }
        settled = true
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        if (settled) {
          return
        }
        settled = true
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

/** Historical projections compose permission/model flags; restore their existing typed meaning. */
export function hostAgentLaunchSettingsSource(
  snapshot: AgentLaunchSettings,
  platform?: NodeJS.Platform,
  hostNativeChatDefaults?: AgentLaunchSettingsSource['nativeChatDefaults']
): AgentLaunchSettingsSource {
  const permission = snapshot.agentPermission
  const choices = snapshot.agentChoices
  const nativeChatDefaults = Object.hasOwn(snapshot, 'nativeChatDefaults')
    ? snapshot.nativeChatDefaults
    : hostNativeChatDefaults
  return {
    // Another build's host can report an agent this one doesn't know as its default.
    defaultTuiAgent: normalizeDefaultTuiAgent(snapshot.defaultTuiAgent),
    disabledTuiAgents: snapshot.disabledTuiAgents,
    agentCmdOverrides: snapshot.agentCmdOverrides,
    ...(snapshot.customCliAgents ? { customCliAgents: snapshot.customCliAgents } : {}),
    ...(nativeChatDefaults !== undefined ? { nativeChatDefaults } : {}),
    ...migrateAgentPermissionChoice(
      {
        agentDefaultArgs: choices?.userArgs ?? permission?.userArgs ?? snapshot.agentDefaultArgs,
        ...(choices ? { agentLaunchChoices: choices.defaults } : {}),
        ...(permission
          ? {
              agentPermissionDefault: permission.default,
              agentPermissionOverrides: permission.overrides
            }
          : {})
      },
      platform
    )
  }
}

export async function readHostAgentLaunchSettingsOnly(
  owner: AgentLaunchSettingsOwner,
  signal?: AbortSignal,
  background?: boolean
): Promise<AgentLaunchSettingsSource | null> {
  const snapshot = await readHostAgentLaunchSettings(owner, signal, background)
  if (snapshot === null) {
    return readHostAgentStartupSettings(owner, signal, background)
  }
  if (!usableAgentPickerDefaultSettings(snapshot)) {
    return null
  }
  const platform = lastVerifiedRuntimeStatus(
    readRuntimeHostStatusEntry(owner.environmentId)
  )?.hostPlatform
  return hostAgentLaunchSettingsSource(snapshot, platform)
}

function completedHostSurfacePreference(
  value: AgentLaunchSettingsSource['nativeChatDefaults']
): HostAgentSurfacePreference {
  const surface = projectHostAgentSurfacePreference(value, true)
  return surface.state === 'pending' ? { state: 'unavailable' } : surface
}

export async function readHostAgentStartupSettings(
  owner: AgentLaunchSettingsOwner,
  signal?: AbortSignal,
  background?: boolean
): Promise<AgentLaunchSettingsSource | null> {
  const result = await callRuntimeRpc(
    { kind: 'environment', environmentId: owner.environmentId },
    'settings.get',
    undefined,
    {
      expectedEnvironmentPairingRevision: owner.pairingRevision,
      ...(owner.runtimeId ? { expectedEnvironmentRuntimeId: owner.runtimeId } : {}),
      signal,
      background,
      timeoutMs: 15_000
    }
  )
  if (!usableAgentPickerDefaultSettings(result?.settings)) {
    return null
  }
  const { nativeChatDefaults, ...settings } = result.settings
  const platform = lastVerifiedRuntimeStatus(
    readRuntimeHostStatusEntry(owner.environmentId)
  )?.hostPlatform
  return {
    ...settings,
    ...migrateAgentPermissionChoice(settings, platform),
    ...(nativeChatDefaults !== undefined ? { nativeChatDefaults } : {})
  }
}

export async function readHostAgentLaunchDefaults(
  owner: AgentLaunchSettingsOwner,
  signal?: AbortSignal,
  background = isRelayedHostCatchUpRead(owner.environmentId, 'settings.get'),
  onProgress?: (progress: HostAgentLaunchProgress) => void
): Promise<HostAgentLaunchDefaults | null> {
  const snapshot = await readHostAgentLaunchSettings(owner, signal, background)
  if (usableAgentPickerDefaultSettings(snapshot)) {
    const platform = lastVerifiedRuntimeStatus(
      readRuntimeHostStatusEntry(owner.environmentId)
    )?.hostPlatform
    const mainSettings = hostAgentLaunchSettingsSource(snapshot, platform)
    const mainPresent = Object.hasOwn(snapshot, 'nativeChatDefaults')
    const projectedSurface = projectHostAgentSurfacePreference(
      snapshot.nativeChatDefaults,
      mainPresent
    )
    const mainSurface: HostAgentSurfacePreference =
      mainPresent && projectedSurface.state === 'pending'
        ? { state: 'unavailable' }
        : projectedSurface
    onProgress?.({ settings: mainSettings, surface: mainSurface })
    if (mainPresent) {
      return { settings: mainSettings, structuredKnown: false, surface: mainSurface }
    }
    const hostSettings = await callRuntimeRpc<RpcResultByMethod['settings.get']>(
      { kind: 'environment', environmentId: owner.environmentId },
      'settings.get',
      undefined,
      {
        expectedEnvironmentPairingRevision: owner.pairingRevision,
        ...(owner.runtimeId ? { expectedEnvironmentRuntimeId: owner.runtimeId } : {}),
        signal,
        background,
        timeoutMs: 15_000
      }
    )
    const present = Object.hasOwn(hostSettings.settings, 'nativeChatDefaults')
    const value = present ? hostSettings.settings.nativeChatDefaults : undefined
    return {
      settings: hostAgentLaunchSettingsSource(snapshot, platform, value),
      structuredKnown: false,
      surface: completedHostSurfacePreference(value)
    }
  }
  const settings = await readHostAgentStartupSettings(owner, signal, background)
  return settings
    ? {
        settings,
        structuredKnown: true,
        surface: completedHostSurfacePreference(settings.nativeChatDefaults)
      }
    : null
}

export async function mutateHostAgentLaunchSettings(
  owner: AgentLaunchSettingsOwner,
  mutation: AgentLaunchSettingsMutation,
  signal?: AbortSignal
): Promise<AgentLaunchSettings> {
  if (
    !(await runtimeEnvironmentSupportsCapability(
      owner.environmentId,
      AGENT_LAUNCH_SETTINGS_CAPABILITY
    ))
  ) {
    throw new Error('agent_launch_settings_unsupported')
  }
  if (
    mutation.type === 'permissions' &&
    (mutation.mode === 'auto' || mutation.agent !== undefined || mutation.exceptAuto) &&
    !(await runtimeEnvironmentSupportsCapability(
      owner.environmentId,
      AGENT_LAUNCH_AUTO_PERMISSIONS_CAPABILITY
    ))
  ) {
    throw new Error('agent_launch_auto_permissions_unsupported')
  }
  if (
    mutation.type === 'permissions' &&
    mutation.syncNativeChat &&
    !(await hostSupportsNativeChatPermissions(owner))
  ) {
    throw new Error('agent_launch_native_chat_permissions_unsupported')
  }
  if (
    (mutation.type === 'permission' || mutation.type === 'user-arguments') &&
    !(await runtimeEnvironmentSupportsCapability(
      owner.environmentId,
      AGENT_LAUNCH_PERMISSION_CHOICE_CAPABILITY
    ))
  ) {
    throw new Error('agent_launch_permission_choice_unsupported')
  }
  if (
    mutation.type === 'launch-choices' &&
    !(await runtimeEnvironmentSupportsCapability(
      owner.environmentId,
      AGENT_LAUNCH_CHOICES_CAPABILITY
    ))
  ) {
    throw new Error('agent_launch_choices_unsupported')
  }
  const result = await callRuntimeRpc<RpcResultByMethod['settings.mutateAgentLaunch']>(
    { kind: 'environment', environmentId: owner.environmentId },
    'settings.mutateAgentLaunch',
    mutation,
    { expectedEnvironmentPairingRevision: owner.pairingRevision, signal, timeoutMs: 15_000 }
  )
  if (!signal?.aborted) {
    forgetHostAgentLaunchReads(owner.environmentId)
    settingsListeners.forEach((listener) => listener(owner, mutation))
  }
  return result.settings
}

export function hostSupportsAutoPermissions(owner: AgentLaunchSettingsOwner): Promise<boolean> {
  return runtimeEnvironmentSupportsCapability(
    owner.environmentId,
    AGENT_LAUNCH_AUTO_PERMISSIONS_CAPABILITY
  )
}

export function hostSupportsNativeChatPermissions(
  owner: AgentLaunchSettingsOwner
): Promise<boolean> {
  return runtimeEnvironmentSupportsCapability(
    owner.environmentId,
    AGENT_LAUNCH_NATIVE_CHAT_PERMISSIONS_CAPABILITY
  )
}

export function hostSupportsOwnChatPermissions(owner: AgentLaunchSettingsOwner): Promise<boolean> {
  return runtimeEnvironmentSupportsCapability(
    owner.environmentId,
    AGENT_SESSION_PERMISSION_OWN_RUNTIME_CAPABILITY
  )
}

export function hostSupportsLaunchChoices(owner: AgentLaunchSettingsOwner): Promise<boolean> {
  return runtimeEnvironmentSupportsCapability(owner.environmentId, AGENT_LAUNCH_CHOICES_CAPABILITY)
}
