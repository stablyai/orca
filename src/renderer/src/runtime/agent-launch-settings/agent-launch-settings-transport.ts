import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { migrateAgentPermissionChoice } from '../../../../shared/agent-launch/permissions/tui-agent-permission-lift'
import { normalizeDefaultTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import { usableAgentPickerDefaultSettings } from '../../../../shared/agent-launch/picker/agent-launch-picker-defaults'
import { lastVerifiedRuntimeStatus } from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import { AGENT_SESSION_PERMISSION_OWN_RUNTIME_CAPABILITY } from '../../../../shared/agent-session/options/permissions/agent-session-permission-modes-capability'
import type {
  AgentLaunchSettings,
  AgentLaunchSettingsMutation,
  AgentLaunchSettingsSource
} from '../../../../shared/agent-launch/choices/agent-launch-settings'
import {
  AGENT_LAUNCH_AUTO_PERMISSIONS_CAPABILITY,
  AGENT_LAUNCH_NATIVE_CHAT_PERMISSIONS_CAPABILITY,
  AGENT_LAUNCH_PERMISSION_CHOICE_CAPABILITY,
  AGENT_LAUNCH_SETTINGS_CAPABILITY,
  AGENT_LAUNCH_CHOICES_CAPABILITY
} from '../../../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import {
  getKeyedSerializedQueueTail,
  runKeyedSerializedOperation
} from '#shared/concurrency/keyed-serialized-operations'
import { captureRuntimeEnvironmentRequestRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'

export type AgentLaunchSettingsOwner = {
  environmentId: string
  pairingRevision?: number
  runtimeId?: string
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

function launchSettingsOwnerKey(owner: AgentLaunchSettingsOwner): string {
  return JSON.stringify([owner.environmentId, owner.pairingRevision, owner.runtimeId])
}

async function fetchHostAgentLaunchSettings(
  owner: AgentLaunchSettingsOwner,
  signal: AbortSignal
): Promise<AgentLaunchSettings | null> {
  if (
    !(await runtimeEnvironmentSupportsCapability(
      owner.environmentId,
      AGENT_LAUNCH_SETTINGS_CAPABILITY,
      15_000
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
      timeoutMs: 15_000
    }
  )
  return result.settings
}

export function readHostAgentLaunchSettings(
  owner: AgentLaunchSettingsOwner,
  signal?: AbortSignal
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
      promise: fetchHostAgentLaunchSettings(owner, abort.signal),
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
  platform?: NodeJS.Platform
): AgentLaunchSettingsSource {
  const permission = snapshot.agentPermission
  const choices = snapshot.agentChoices
  return {
    // Another build's host can report an agent this one doesn't know as its default.
    defaultTuiAgent: normalizeDefaultTuiAgent(snapshot.defaultTuiAgent),
    disabledTuiAgents: snapshot.disabledTuiAgents,
    agentCmdOverrides: snapshot.agentCmdOverrides,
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

export async function readHostAgentStartupSettings(
  owner: AgentLaunchSettingsOwner,
  signal?: AbortSignal
): Promise<AgentLaunchSettingsSource | null> {
  const result = await callRuntimeRpc(
    { kind: 'environment', environmentId: owner.environmentId },
    'settings.get',
    undefined,
    {
      expectedEnvironmentPairingRevision: owner.pairingRevision,
      ...(owner.runtimeId ? { expectedEnvironmentRuntimeId: owner.runtimeId } : {}),
      signal,
      timeoutMs: 15_000
    }
  )
  if (!usableAgentPickerDefaultSettings(result?.settings)) {
    return null
  }
  const settings = result.settings
  const platform = lastVerifiedRuntimeStatus(
    readRuntimeHostStatusEntry(owner.environmentId)
  )?.hostPlatform
  return { ...settings, ...migrateAgentPermissionChoice(settings, platform) }
}

export async function readHostAgentLaunchDefaults(
  owner: AgentLaunchSettingsOwner,
  signal?: AbortSignal
): Promise<{ settings: AgentLaunchSettingsSource; structuredKnown: boolean } | null> {
  const snapshot = await readHostAgentLaunchSettings(owner, signal).catch((error: unknown) => {
    if (error instanceof Error && error.name === 'AbortError') {
      throw error
    }
    return null
  })
  if (usableAgentPickerDefaultSettings(snapshot)) {
    const platform = lastVerifiedRuntimeStatus(
      readRuntimeHostStatusEntry(owner.environmentId)
    )?.hostPlatform
    return { settings: hostAgentLaunchSettingsSource(snapshot, platform), structuredKnown: false }
  }
  const settings = await readHostAgentStartupSettings(owner, signal)
  return settings ? { settings, structuredKnown: true } : null
}

const pendingWrites = new Map<string, Promise<void>>()

/** Settles once the launch settings writes under way for this host have. */
export function hostAgentLaunchSettingsWritten(environmentId: string): Promise<void> {
  return getKeyedSerializedQueueTail(pendingWrites, environmentId)
}

/** Writes from anywhere in this window reach a host in the order they were asked for.
 *  `stillWanted` skips the write if the host's settings no longer match what was decided on. */
export function mutateHostAgentLaunchSettings(
  requested: AgentLaunchSettingsOwner,
  mutation: AgentLaunchSettingsMutation,
  stillWanted?: (current: AgentLaunchSettings) => boolean
): Promise<AgentLaunchSettings> {
  // Pinned now, so a host paired again meanwhile refuses what was queued for the old pairing.
  const owner = {
    ...requested,
    pairingRevision: captureRuntimeEnvironmentRequestRevision(
      requested.environmentId,
      requested.pairingRevision
    )
  }
  return runKeyedSerializedOperation(pendingWrites, owner.environmentId, async () => {
    const current = stillWanted ? await readHostAgentLaunchSettings(owner) : null
    return current && !stillWanted?.(current) ? current : sendMutation(owner, mutation)
  })
}

async function sendMutation(
  owner: AgentLaunchSettingsOwner,
  mutation: AgentLaunchSettingsMutation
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
    { expectedEnvironmentPairingRevision: owner.pairingRevision, timeoutMs: 15_000 }
  )
  for (const [key, entry] of inFlightLaunchSettingsReads) {
    if (entry.environmentId === owner.environmentId) {
      inFlightLaunchSettingsReads.delete(key)
    }
  }
  settingsListeners.forEach((listener) => listener(owner, mutation))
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
