import { withProjectAgentLaunchDefaults } from '../../../../shared/agent-launch/choices/project-agent-launch-defaults'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'
import { useAppStateValue, useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import { useCallback, useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { useAppStore } from '@/store/index'
import { lastVerifiedRuntimeStatus } from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { AppState } from '@/store/types'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  resolveAgentLaunchOwner,
  type ProspectiveWorkspace
} from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import { workspaceKindForWorktreeId } from '../../../../shared/agent-launch/contracts/workspace-launch-kind'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import {
  type AgentLaunchPreferences,
  type Snapshot,
  current,
  resource,
  acquire,
  snapshotKey,
  cachedSnapshot,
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
      : {})
  }
  const { executionHostId } = resolveAgentLaunchOwner(state, workspace)
  const host = parseExecutionHostId(executionHostId)
  const owner =
    host?.kind === 'runtime'
      ? {
          environmentId: host.environmentId,
          pairingRevision: getRuntimeEnvironmentRevision(host.environmentId),
          runtimeId: lastVerifiedRuntimeStatus(readRuntimeStatuses().get(host.environmentId))
            ?.runtimeId
        }
      : null
  return { desktop, owner, project: findLaunchProjectRepo(state, workspace, executionHostId) }
}

/** The workspace's repo row on its execution host carries the project's launch defaults. */
export function findLaunchProjectRepo(
  state: Pick<AppState, 'repos'>,
  workspace: ProspectiveWorkspace,
  executionHostId: string
) {
  const repoId =
    workspace.repoId ?? (workspace.worktreeId ? getRepoIdFromWorktreeId(workspace.worktreeId) : '')
  return workspace.kind === 'git-worktree' && repoId
    ? (state.repos?.find((repo) => repoMatchesHostIdentity(repo, repoId, executionHostId)) ?? null)
    : null
}

/** The project's default agent for a workspace that may not exist yet. */
export function useLaunchProjectDefaultAgent(workspace: ProspectiveWorkspace) {
  return useAppStore(
    (state) =>
      findLaunchProjectRepo(state, workspace, workspace.executionHostId ?? LOCAL_EXECUTION_HOST_ID)
        ?.agentLaunchDefaults?.defaultTuiAgent
  )
}

/** The current owner model map shares the existing availability fallback. */
export function readAgentLaunchPreferencesForWorkspace(
  state: AppState,
  workspace: ProspectiveWorkspace
): AgentLaunchPreferences {
  const { desktop, owner, project } = preferencesForWorkspace(state, workspace)
  const snapshot = owner
    ? cachedSnapshot(
        owner.environmentId,
        snapshotKey(owner.environmentId, owner.pairingRevision, owner.runtimeId)
      )
    : null
  return withProjectAgentLaunchDefaults(
    effectiveAgentLaunchPreferences(owner, desktop, snapshot),
    project
  )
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
  const { desktop, owner, project } = preferencesForWorkspace(state, workspace)
  if (!owner) {
    return withProjectAgentLaunchDefaults(desktop, project)
  }
  const entry = resource(owner)
  const { promise, resolve, reject } = Promise.withResolvers<Snapshot>()
  const listener = (): void => {
    if (signal?.aborted || !current(entry)) {
      reject(cancelled())
    } else if (entry.snapshot !== null) {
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
    return withProjectAgentLaunchDefaults(
      effectiveAgentLaunchPreferences(owner, desktop, snapshot),
      project
    )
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
  open: boolean,
  /** Omitted by surfaces that edit the host's own defaults. */
  workspace?: ProspectiveWorkspace
) {
  const project = useAppStateValue((state) =>
    workspace && owner ? findLaunchProjectRepo(state, workspace, owner.executionHostId) : null
  )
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
    const snapshot = cachedSnapshot(environmentId, key)
    const preferences = effectiveAgentLaunchPreferences(
      environmentId ? { environmentId, pairingRevision, runtimeId: runtimeId ?? undefined } : null,
      {
        defaultTuiAgent: desktopSettings?.defaultTuiAgent,
        disabledTuiAgents: desktopSettings?.disabledTuiAgents,
        agentLaunchChoices: desktopSettings?.agentLaunchChoices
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
      snapshot === null,
      isInheritedAgentLaunchPreferences(preferences)
    ] as const
  })
  const [
    defaultTuiAgent,
    disabledTuiAgents,
    agentLaunchChoices,
    agentDefaultArgs,
    agentPermissionDefault,
    agentPermissionOverrides,
    pending,
    inherited
  ] = useAppViewExternalStore(
    useCallback(
      (listener: () => void) => subscribeHostPreferences(subscription, listener),
      [subscription]
    ),
    () => effectiveSnapshot(undefined),
    () => effectiveSnapshot(undefined)
  )
  if (!environmentId) {
    return {
      settings: desktopSettings && withProjectAgentLaunchDefaults(desktopSettings, project),
      pending: false,
      inherited: false,
      choicesFromDesktop: true
    }
  }
  return {
    pending,
    inherited,
    // Compared before project layering, which replaces the choices object.
    choicesFromDesktop: agentLaunchChoices === desktopSettings?.agentLaunchChoices,
    settings: withProjectAgentLaunchDefaults(
      {
        ...desktopSettings,
        defaultTuiAgent,
        disabledTuiAgents,
        agentLaunchChoices,
        agentDefaultArgs,
        agentPermissionDefault,
        agentPermissionOverrides,
        agentCmdOverrides: {},
        agentDefaultEnv: {},
        nativeChatSessionOptions: {},
        nativeChatPermissionMode: undefined
      },
      project
    )
  }
}
