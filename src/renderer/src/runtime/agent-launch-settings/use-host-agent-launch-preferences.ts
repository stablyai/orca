import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import { useCallback, useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import type { AppState } from '@/store/types'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  resolveAgentLaunchOwner,
  type ProspectiveWorkspace
} from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import { workspaceKindForWorktreeId } from '#shared/agent-launch/contracts/workspace-launch-kind'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import {
  type AgentLaunchPreferences,
  type Snapshot,
  current,
  resource,
  acquire,
  snapshotKey,
  cachedSnapshot,
  cachedHostSurfacePreference,
  effectiveAgentLaunchPreferences,
  isInheritedAgentLaunchPreferences
} from './host-agent-launch-preferences-resource'

const cancelled = (): DOMException => new DOMException('Agent preferences cancelled', 'AbortError')

function preferencesForWorkspace(state: AppState, workspace: ProspectiveWorkspace) {
  const desktop: AgentLaunchPreferences = {
    defaultTuiAgent: state.settings?.defaultTuiAgent,
    disabledTuiAgents: state.settings?.disabledTuiAgents,
    ...(state.settings?.agentLaunchChoices !== undefined
      ? { agentLaunchChoices: state.settings.agentLaunchChoices }
      : {}),
    ...(state.settings?.customCliAgents !== undefined
      ? { customCliAgents: state.settings.customCliAgents }
      : {})
  }
  const host = parseExecutionHostId(resolveAgentLaunchOwner(state, workspace).executionHostId)
  const owner =
    host?.kind === 'runtime'
      ? {
          environmentId: host.environmentId,
          pairingRevision: getRuntimeEnvironmentRevision(host.environmentId),
          runtimeId: lastVerifiedRuntimeStatus(readRuntimeHostStatusEntry(host.environmentId))
            ?.runtimeId
        }
      : null
  return { desktop, owner }
}

function cachedPreferencesForWorkspace(
  state: AppState,
  workspace: ProspectiveWorkspace,
  read: 'answer' | 'fresh'
) {
  const { desktop, owner } = preferencesForWorkspace(state, workspace)
  const snapshot = owner
    ? cachedSnapshot(
        owner.environmentId,
        snapshotKey(owner.environmentId, owner.pairingRevision, owner.runtimeId),
        read
      )
    : null
  return { desktop, owner, snapshot }
}

/** The current owner model map shares the existing availability fallback. */
export function readAgentLaunchPreferencesForWorkspace(
  state: AppState,
  workspace: ProspectiveWorkspace
): AgentLaunchPreferences {
  const { desktop, owner, snapshot } = cachedPreferencesForWorkspace(state, workspace, 'answer')
  return effectiveAgentLaunchPreferences(owner, desktop, snapshot)
}

/** Null until the workspace's runtime host has answered, so callers wait instead of auto-picking. */
export function readAnsweredAgentLaunchPreferencesForWorkspace(
  state: AppState,
  workspace: ProspectiveWorkspace
): AgentLaunchPreferences | null {
  const { desktop, owner, snapshot } = cachedPreferencesForWorkspace(state, workspace, 'fresh')
  const surface = owner
    ? cachedHostSurfacePreference(
        owner.environmentId,
        snapshotKey(owner.environmentId, owner.pairingRevision, owner.runtimeId)
      )
    : null
  return owner && (snapshot === null || surface?.state === 'pending')
    ? null
    : effectiveAgentLaunchPreferences(owner, desktop, snapshot)
}

export function readAgentLaunchPreferencesForWorktree(
  state: AppState,
  worktreeId: string
): AgentLaunchPreferences {
  return readAgentLaunchPreferencesForWorkspace(state, {
    kind: workspaceKindForWorktreeId(worktreeId),
    worktreeId
  })
}

export async function ensureAgentLaunchPreferences(
  state: AppState,
  workspace: ProspectiveWorkspace,
  signal?: AbortSignal
): Promise<AgentLaunchPreferences> {
  if (signal?.aborted) {
    throw cancelled()
  }
  const { desktop, owner } = preferencesForWorkspace(state, workspace)
  if (!owner) {
    return desktop
  }
  const entry = resource(owner)
  const { promise, resolve, reject } = Promise.withResolvers<Snapshot>()
  const listener = (): void => {
    if (signal?.aborted || !current(entry)) {
      reject(cancelled())
    } else if (entry.snapshot !== null && entry.surface.state !== 'pending') {
      resolve(entry.snapshot)
    }
  }
  const release = acquire(entry, listener, false)
  signal?.addEventListener('abort', listener, { once: true })
  try {
    listener()
    const snapshot = await promise
    if (signal?.aborted || !current(entry)) {
      throw cancelled()
    }
    return effectiveAgentLaunchPreferences(owner, desktop, snapshot)
  } finally {
    signal?.removeEventListener('abort', listener)
    release()
  }
}

// Takes the whole subscription so contact/open stay inputs; React Compiler keys a callback on the fields it reads.
function subscribeHostPreferences(
  subscription: {
    environmentId: string | undefined
    pairingRevision: number | undefined
    runtimeId: string | null | undefined
    active: boolean
  },
  listener: () => void
): () => void {
  if (!subscription.environmentId || !subscription.active) {
    return () => {}
  }
  return acquire(
    resource({
      environmentId: subscription.environmentId,
      pairingRevision: subscription.pairingRevision,
      runtimeId: subscription.runtimeId ?? undefined
    }),
    listener,
    true
  )
}

export function useHostAgentMenuSettings(
  owner: {
    executionHostId: string
    pairingRevision: number | undefined
    runtimeId: string | null | undefined
    contact: string
  } | null,
  desktopSettings: GlobalSettings | null,
  active: boolean,
  open: boolean
) {
  const host = parseExecutionHostId(owner?.executionHostId)
  const environmentId = host?.kind === 'runtime' ? host.environmentId : undefined
  const { pairingRevision, runtimeId, contact } = owner ?? {}
  // Contact and reopen changes renew the subscription, not the resource identity.
  const subscription = useMemo(
    () => ({ environmentId, pairingRevision, runtimeId, contact, active, open }),
    [environmentId, pairingRevision, runtimeId, contact, active, open]
  )
  const key = snapshotKey(environmentId, pairingRevision, runtimeId)
  const effectiveSnapshot = useShallow(() => {
    const snapshot = cachedSnapshot(environmentId, key, 'snapshot')
    const surface = cachedHostSurfacePreference(environmentId, key)
    const surfacePending = surface?.state === 'pending'
    const preferences = effectiveAgentLaunchPreferences(
      environmentId ? { environmentId, pairingRevision, runtimeId: runtimeId ?? undefined } : null,
      {
        defaultTuiAgent: desktopSettings?.defaultTuiAgent,
        disabledTuiAgents: desktopSettings?.disabledTuiAgents,
        agentLaunchChoices: desktopSettings?.agentLaunchChoices,
        customCliAgents: desktopSettings?.customCliAgents
      },
      snapshot
    )
    return [
      preferences.defaultTuiAgent,
      preferences.disabledTuiAgents,
      preferences.agentLaunchChoices,
      preferences.agentDefaultArgs,
      preferences.agentPermissionDefault,
      preferences.agentPermissionOverrides,
      preferences.customCliAgents,
      preferences.nativeChatDefaults,
      snapshot === null,
      isInheritedAgentLaunchPreferences(preferences),
      surface?.state,
      surfacePending
    ] as const
  })
  const [
    defaultTuiAgent,
    disabledTuiAgents,
    agentLaunchChoices,
    agentDefaultArgs,
    agentPermissionDefault,
    agentPermissionOverrides,
    customCliAgents,
    nativeChatDefaults,
    pending,
    inherited,
    ,
    surfacePending
  ] = useAppViewExternalStore(
    useCallback(
      (listener: () => void) => subscribeHostPreferences(subscription, listener),
      [subscription]
    ),
    () => effectiveSnapshot(undefined),
    () => effectiveSnapshot(undefined)
  )
  const surface = cachedHostSurfacePreference(environmentId, key)
  if (!environmentId) {
    return {
      settings: desktopSettings,
      pending: false,
      inherited: false,
      surfacePending: false,
      surface: { state: 'unavailable' as const }
    }
  }
  return {
    pending,
    surfacePending,
    surface: surface ?? { state: 'unavailable' as const },
    inherited,
    nativeChatDefaults,
    settings: {
      ...desktopSettings,
      defaultTuiAgent,
      disabledTuiAgents,
      agentLaunchChoices,
      agentDefaultArgs,
      agentPermissionDefault,
      agentPermissionOverrides,
      customCliAgents,
      agentCmdOverrides: {},
      agentDefaultEnv: {},
      nativeChatSessionOptions: {},
      nativeChatPermissionMode: undefined
    }
  }
}
