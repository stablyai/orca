import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { useAppStateViewActive } from '@/store/retained-views/app-state-view'
import { useShallow } from '@/store/shallow'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { firstFrameOptionState } from '@/lib/agent-session/options/structured-agent-session-option-first-frame'
import { structuredAgentSessionSeedCatalog } from '#shared/agent-session/options/model-catalog/structured-agent-session-seed-catalog'
import {
  applyStructuredAgentSessionModelCatalog,
  settleStructuredAgentSessionBuiltinCatalog,
  type StructuredAgentSessionOptionState
} from '#shared/agent-session/options/structured-agent-session-options'
import { structuredLaunchSeedOptions } from '#shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { resolveNewChatPermissionForSettings } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type {
  AgentPermissionScopeOrigin,
  AgentPermissionScopeTarget
} from '#shared/agent-launch/permissions/agent-permission-scopes'
import { useAppStore } from '@/store/index'
import { folderIdOfSelector } from '#shared/workspace/identity/workspace-scope'
import { joinHostModelListingWait } from '#shared/agent-session/options/model-catalog/host-model-listing-waits'
import { recordHostModelCatalogSnapshot } from '@/runtime/native-chat/model-catalogs/host-model-catalog-snapshots'
import {
  structuredAgentSessionHostKey,
  useStructuredAgentSessionHostCapabilityState
} from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { usesModelSpecificAcpEfforts } from '#shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import {
  structuredAgentSessionOptionView,
  structuredAgentSessionShownSnapshot
} from '#shared/agent-session/options/view/structured-agent-session-option-view'

import type { SessionOptionDescriptor } from '#shared/native-chat/input/native-chat-session-options'
import type { AgentSessionUnavailable } from '#shared/agent-session/failures/agent-session-availability'

type LaunchSeedSettings = Parameters<typeof structuredLaunchSeedOptions>[0]

function resolveLocalScope(
  worktreeId: string | undefined,
  repoId: string | undefined,
  cwd: string | undefined
): AgentPermissionScopeTarget | null {
  const state = useAppStore.getState()
  if (worktreeId) {
    const folderId = folderIdOfSelector(worktreeId)
    if (folderId) {
      const folder = state.folderWorkspaces.find((entry) => entry.id === folderId)
      return folder ? { cwd: cwd ?? folder.folderPath } : cwd ? { cwd } : null
    }
    for (const [candidateRepoId, worktrees] of Object.entries(state.worktreesByRepo)) {
      const worktree = worktrees.find((entry) => entry.id === worktreeId)
      if (worktree) {
        const repo = state.repos.find((entry) => entry.id === (worktree.repoId || candidateRepoId))
        return {
          projectId: repo?.id ?? candidateRepoId,
          projectRootPath: repo?.path,
          projectName: repo?.displayName,
          cwd: cwd ?? worktree.path
        }
      }
    }
  }
  if (repoId) {
    const repo = state.repos.find((entry) => entry.id === repoId)
    return {
      projectId: repoId,
      projectRootPath: repo?.path,
      projectName: repo?.displayName,
      cwd: cwd ?? repo?.path
    }
  }
  if (cwd) {
    const repo = state.repos.find((entry) => entry.path === cwd)
    return {
      projectId: repo?.id,
      projectRootPath: repo?.path,
      projectName: repo?.displayName,
      cwd
    }
  }
  return null
}

function createLaunchSeedSelector(
  agent: TuiAgent | null,
  permissionScope: AgentPermissionScopeTarget | null
) {
  let previous: LaunchSeedSettings
  let seed: ReturnType<typeof structuredLaunchSeedOptions>
  let permissionOrigin: AgentPermissionScopeOrigin | undefined
  return (settings: LaunchSeedSettings) => {
    if (settings !== previous) {
      seed = agent
        ? structuredLaunchSeedOptions(settings, agent, 'chat', permissionScope)
        : undefined
      permissionOrigin = agent
        ? resolveNewChatPermissionForSettings(agent, settings, null, permissionScope)?.scopeOrigin
        : undefined
      previous = settings
    }
    return { seed, permissionOrigin }
  }
}

/** What a new chat shows. Its create replaces the saved selection once a pick names a model, so the picks alone count then. */
export function newChatOptionDescriptors(
  state: StructuredAgentSessionOptionState,
  seed: Readonly<Record<string, string>> | undefined,
  picks: Readonly<Record<string, string>> | undefined
): SessionOptionDescriptor[] {
  return structuredAgentSessionShownSnapshot(
    picks?.model
      ? structuredAgentSessionOptionView(state, seed, {}, picks)
      : structuredAgentSessionOptionView(state, seed, picks ?? {})
  )
}

/** The model and options a chat that has no session yet would start with, from its host's listing. */
export function useNewChatOptionSnapshot({
  scope,
  agent,
  picks,
  executionHostId,
  worktreeId,
  repoId,
  cwd,
  hostSeed,
  hostPermissionOrigin,
  locked = false
}: {
  /** Names the chat to be, so another one starts its own read. */
  scope: string | undefined
  agent: TuiAgent | null
  /** What the user chose over the saved defaults. */
  picks: Readonly<Record<string, string>> | undefined
  executionHostId: string | undefined
  worktreeId: string | undefined
  repoId?: string | undefined
  cwd?: string | undefined
  /** What a paired server said the chat starts with; without it, its listing's default stands. */
  hostSeed?: Readonly<Record<string, string>>
  hostPermissionOrigin?: AgentPermissionScopeOrigin
  locked?: boolean
}) {
  const target = useMemo(
    () => structuredAgentSessionTargetForHost(executionHostId),
    [executionHostId]
  )
  // A view the user left stops waiting for the host, and asks again once it is back.
  const shown = useAppStateViewActive()
  const key = JSON.stringify([scope, executionHostId, agent, worktreeId])
  // Empty names no worktree, as the snapshots key such a chat.
  const worktree = worktreeId ? toRuntimeWorktreeSelector(worktreeId) : ''
  const [catalog, setCatalog] = useState<{
    key: string
    state: StructuredAgentSessionOptionState
    unavailable?: AgentSessionUnavailable
  } | null>(null)
  const [demand, setDemand] = useState(0)
  // A local chat seeds the saved selection and permission default, as its launch will; a paired host names its own.
  const localScope = useMemo(
    () => (target?.kind === 'local' ? resolveLocalScope(worktreeId, repoId, cwd) : null),
    [cwd, repoId, target?.kind, worktreeId]
  )
  const selectSeed = useMemo(() => createLaunchSeedSelector(agent, localScope), [agent, localScope])
  const localResolved = useAppStoreKeyWhen(
    target?.kind === 'local' && agent !== null,
    'settings',
    useShallow(selectSeed),
    undefined
  )
  const launchSeed = localResolved?.seed ?? hostSeed
  const permissionOrigin =
    target?.kind === 'local' ? localResolved?.permissionOrigin : hostPermissionOrigin
  const seedsModel = launchSeed?.model !== undefined
  const seed = useMemo(
    () =>
      agent && target
        ? firstFrameOptionState(agent, target, {
            newLaunch: true,
            worktree,
            seedsModel
          })
        : null,
    [agent, seedsModel, target, worktree]
  )
  const canDiscoverEfforts =
    useStructuredAgentSessionHostCapabilityState(
      agent && usesModelSpecificAcpEfforts(agent) ? target : null,
      AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY
    ) === 'supported'
  const selectedModel = canDiscoverEfforts ? (picks?.model ?? launchSeed?.model) : undefined
  const selectedModelRef = useRef<string | undefined>(undefined)
  useEffect(() => {
    selectedModelRef.current = selectedModel
  }, [selectedModel])
  const baseStateRef = useRef<{ loading: boolean; attempted: Set<string> }>({
    loading: false,
    attempted: new Set()
  })
  useEffect(() => {
    if (!shown || !agent || !target || !seed) {
      return
    }
    const baseState = { loading: true, attempted: new Set<string>() }
    baseStateRef.current = baseState
    const initialModel = selectedModelRef.current
    let sentInitialModel = false
    // Re-reads while the host's listing runs; a failed read falls back to the built-in list instead of a dead pill.
    return joinHostModelListingWait(
      `${structuredAgentSessionHostKey(target)}\u0000${agent}\u0000${key}`,
      () => {
        sentInitialModel = true
        return callStructuredAgentSession(target, 'agentSession.modelCatalog', {
          agent,
          ...(initialModel ? { selectedModel: initialModel } : {}),
          ...(worktreeId ? { worktree: worktreeId } : {}),
          waitForListing: true
        })
      },
      (answer) => {
        if (!answer || !answer.listingInProgress) {
          baseState.loading = false
          if (sentInitialModel && initialModel && answer && !answer.listingInProgress) {
            baseState.attempted.add(initialModel)
          }
        }
        if (answer) {
          // The next new chat there opens from this answer instead of waiting for its own read.
          recordHostModelCatalogSnapshot(target, agent, worktree, answer)
        }
        setCatalog((previous) => ({
          key,
          // A failed re-read says nothing about whether the agent can start.
          unavailable: answer
            ? answer.unavailable
            : previous?.key === key
              ? previous.unavailable
              : undefined,
          state: answer
            ? applyStructuredAgentSessionModelCatalog(
                seed,
                structuredAgentSessionSeedCatalog(agent),
                answer,
                { newLaunch: true }
              )
            : // A failed re-read keeps a list an earlier read already brought.
              settleStructuredAgentSessionBuiltinCatalog(
                previous?.key === key ? previous.state : seed,
                false
              )
        }))
      }
    )
  }, [agent, demand, key, seed, shown, target, worktree, worktreeId])
  const currentCatalog = catalog?.key === key ? catalog.state : null
  const demandedModel =
    canDiscoverEfforts &&
    selectedModel &&
    currentCatalog &&
    currentCatalog.catalogSource === 'host' &&
    !currentCatalog.listingInProgress &&
    currentCatalog.catalog?.models.some(
      (row) => row.id === selectedModel && row.effortsKnown === false
    )
      ? selectedModel
      : undefined
  useEffect(() => {
    if (!shown || !agent || !target || !seed || !demandedModel || !currentCatalog) {
      return
    }
    const baseState = baseStateRef.current
    if (baseState.loading || baseState.attempted.has(demandedModel)) {
      return
    }
    return joinHostModelListingWait(
      `${structuredAgentSessionHostKey(target)}\u0000${agent}\u0000${key}\u0000${demandedModel}`,
      () =>
        callStructuredAgentSession(target, 'agentSession.modelCatalog', {
          agent,
          selectedModel: demandedModel,
          ...(worktreeId ? { worktree: worktreeId } : {}),
          waitForListing: true
        }),
      (answer) => {
        if (!answer) {
          baseState.attempted.add(demandedModel)
          return
        }
        if (answer.listingInProgress) {
          return
        }
        baseState.attempted.add(demandedModel)
        if (answer.origin === 'unknown') {
          return
        }
        recordHostModelCatalogSnapshot(target, agent, worktree, answer)
        setCatalog({
          key,
          unavailable: answer.unavailable,
          state: applyStructuredAgentSessionModelCatalog(
            seed,
            structuredAgentSessionSeedCatalog(agent),
            answer,
            { newLaunch: true }
          )
        })
      }
    )
  }, [agent, currentCatalog, demand, demandedModel, key, seed, shown, target, worktree, worktreeId])
  const state = currentCatalog ?? seed
  const scopedState = useMemo(
    () =>
      state && permissionOrigin ? { ...state, permissionModeOrigin: permissionOrigin } : state,
    [permissionOrigin, state]
  )
  const snapshot = useMemo(
    () =>
      scopedState
        ? newChatOptionDescriptors(scopedState, launchSeed, picks).map((option) => ({
            ...option,
            settable: option.settable && !locked
          }))
        : [],
    [locked, launchSeed, picks, scopedState]
  )
  const demandModelCatalog = useCallback(() => setDemand((count) => count + 1), [])
  return {
    target,
    snapshot,
    demandModelCatalog,
    launchSeed,
    chosenModel: picks?.model ?? launchSeed?.model,
    catalog: state?.catalog,
    /** Until the host's list arrives a model is named from its id alone. */
    listed: state?.catalogSource !== 'seed',
    unavailable: catalog?.key === key ? catalog.unavailable : undefined
  }
}
