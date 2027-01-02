import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAgentMenuObservation } from '@/components/agent/launch-menu/use-new-tab-agent-menu-rows'
import { savedAgentPickerAnswer } from '@/components/agent/picker-catalog/agent-picker-saved-answers'
import type { ComposerAgentRows } from '@/hooks/composer-state/card-projection/composer-agent-rows-target'
import { agentChoicePending } from '@/lib/agent-session/launch/inventory/host-chat-program'
import { useAgentsOfferedForLaunch } from '@/lib/agent-session/launch/inventory/host-chat-program-acquisition'
import type { NewTabAgentMenuModel } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'
import type { AgentLaunchSurface } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import {
  composerLaunchWorkspace,
  pickerDraftForOtherProject,
  customAgentLaunchInputs,
  resolveComposerQuickAgentSelection,
  pickerInputsForOtherProject,
  quickWorkspacePickerInputs,
  type QuickWorkspacePickerInputs
} from '@/lib/workspace/creation/quick-workspace-agent-selection'
import { useAppStore } from '@/store/index'
import { useComposerHostPairing } from '@/lib/workspace/creation/composer-host-pairing'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'
import { parseRoutableExecutionHostId } from '#shared/execution-host/execution-host'
import { useShallow } from '@/store/shallow'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import type { ComposerCardProps } from '@/hooks/useComposerState'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '#shared/agent-launch/picker/agent-launch-picker'
import { pickQuickWorkspaceAgent } from '#shared/agent-launch/catalog/quick-workspace-agent-selection'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { rememberNewChatPick } from '@/lib/agent-session/options/native-chat-session-option-settings-write'
import type { ComposerAgentPick, ComposerModalData } from './composer-modal-data'
import { useComposerAgentPreferences } from './use-composer-agent-preferences'
import { useAgreedQuickWorkspacePickerInputs } from './use-agreed-quick-workspace-picker-inputs'

/** Older drafts only identify the owner through their original placement. */
function savedTarget({
  resumed,
  initialProjectGroupId,
  initialWorkspaceTarget,
  initialRepoId
}: ComposerModalData): ComposerAgentPick['target'] {
  if (resumed?.projectless) {
    return resumed.projectlessHostId
      ? {
          projectId: null,
          hostId: resumed.projectlessHostId,
          pairing: resumed.projectlessPairing
        }
      : undefined
  }
  if (initialProjectGroupId) {
    return { projectId: `project-group:${initialProjectGroupId}` }
  }
  if (initialWorkspaceTarget) {
    return { ...initialWorkspaceTarget, repoId: initialRepoId }
  }
  return undefined
}

function listedAgents(model: NewTabAgentMenuModel): Set<TuiAgent> | null {
  const detected = model.state === 'settled' ? model.detection.detectedIds : null
  return detected && new Set(detected)
}

/** A loading menu may still list it, so only a settled one rules it out. */
function customChatOffered(model: NewTabAgentMenuModel, agent: string): boolean {
  return (
    model.state === 'loading' ||
    model.rows.some((row) => row.kind === 'chat' && row.custom === true && row.agent === agent)
  )
}

/** Which agent the create form would start, from the user's pick or the settled default. */
export function useComposerQuickAgent(
  cardProps: ComposerCardProps,
  modalData: ComposerModalData,
  noProject: { active: boolean; selected: boolean; agentRows: ComposerAgentRows | null }
) {
  const [selection, setSelection] = useState(() => {
    const saved = modalData.resumed?.agent
    const pick: ComposerAgentPick | undefined = saved
      ? { ...saved, target: saved.target ?? savedTarget(modalData) }
      : undefined
    return { pick, saved: Boolean(saved) && !modalData.resumed?.agentWasInUse }
  })
  const { pick: quickAgentPick, saved } = selection
  const quickAgentOverride = quickAgentPick?.agent
  const agentRows = noProject.active ? noProject.agentRows : cardProps.agentRows
  const observation = useAgentMenuObservation(
    agentRows?.target ?? null,
    Boolean(agentRows),
    agentRows?.detectionTarget
  )
  const detectedAgentIds = noProject.active
    ? listedAgents(observation.model)
    : cardProps.detectedAgentIds
  // The picker rows' workspace when known, so the offered list and the rows read one host.
  const launchWorkspace = agentRows?.target.workspace ?? composerLaunchWorkspace(cardProps)
  const offeredAgentIds = useAgentsOfferedForLaunch(launchWorkspace, detectedAgentIds)
  const detected = detectedAgentIds ? [...detectedAgentIds] : null
  const choicePending = (agent: TuiAgent): boolean =>
    agentChoicePending(useAppStore.getState(), agent, launchWorkspace, detected)
  const { disabledTuiAgents: hostDisabled } = observation.preferences
  const settings = useAppStoreKeyWhen(
    observation.preferencesInherited,
    'settings',
    useShallow(
      (value) =>
        value && {
          defaultTuiAgent: value.defaultTuiAgent,
          disabledTuiAgents: value.disabledTuiAgents
        }
    ),
    null
  )
  const agentPreferences = useComposerAgentPreferences(observation, settings)
  // Pending discovery preserves the existing catalog fallback; current facts settle the default.
  const preferredQuickAgent = pickQuickWorkspaceAgent(
    agentPreferences.defaultTuiAgent,
    detectedAgentIds,
    agentPreferences.disabledTuiAgents,
    offeredAgentIds,
    choicePending
  )
  const projectId = noProject.active ? null : cardProps.selectedProjectId
  const startsVm = !noProject.active && Boolean(cardProps.selectedEphemeralVmRecipeId)
  const hostId = agentRows?.target.workspace.executionHostId
  const repoId = agentRows?.target.workspace.repoId
  const original = quickAgentPick?.target
  const pairing = useComposerHostPairing(hostId, original?.pairing)
  const target = useMemo(
    () => (hostId ? { projectId, hostId, repoId, pairing: pairing.observed } : undefined),
    [projectId, hostId, repoId, pairing.observed]
  )
  // Folder groups and projectless threads on the same host otherwise share a menu context.
  const contextKey = JSON.stringify([projectId, observation.contextKey, pairing.observed])
  const pickIsForHost = Boolean(target && original?.hostId === hostId && pairing.matches)
  const pickIsForTarget = Boolean(
    target &&
    original &&
    original.projectId === projectId &&
    (original.hostId === undefined || pickIsForHost) &&
    (original.repoId === undefined || original.repoId === repoId)
  )
  // Older drafts can only identify their host once the saved project appears in the catalog.
  useEffect(() => {
    if (pickIsForTarget && target && quickAgentPick && (!original?.hostId || pairing.updated)) {
      setSelection({ saved, pick: { ...quickAgentPick, target } })
    }
  }, [original?.hostId, pairing.updated, pickIsForTarget, quickAgentPick, saved, target])
  // Detection can briefly omit the picked CLI; selectionFor blocks Create until it returns.
  const pickedForTarget = !saved && pickIsForTarget
  // Derived, never stored: a fallback must not erase the pick.
  const quickAgent = resolveComposerQuickAgentSelection({
    quickAgentOverride,
    preferredQuickAgent,
    detectedAgentIds,
    offeredAgentIds,
    pickedForTarget,
    customChatOffered: (agent) => agentRows !== null && customChatOffered(observation.model, agent),
    disabledTuiAgents: hostDisabled,
    choicePending
  })
  const chipAgentIds =
    offeredAgentIds &&
    new Set([
      ...offeredAgentIds,
      ...(quickAgent && isTuiAgent(quickAgent) && choicePending(quickAgent) ? [quickAgent] : [])
    ])
  // A fallback agent must neither use nor erase the user's setup for this destination.
  const scopedPick = useMemo((): ComposerAgentPick | undefined => {
    if (!quickAgentPick) {
      return undefined
    }
    const { agent, surface, draft, launch } = quickAgentPick
    // A VM has no host to compare yet; provisioning checks whether it can open the picked surface.
    if (startsVm && !target) {
      return { agent, surface }
    }
    if (!target || (!pickIsForTarget && !pickIsForHost)) {
      return { agent }
    }
    if (!draft) {
      return { agent, surface, target }
    }
    const inputs =
      launch ??
      (isTuiAgent(agent)
        ? quickWorkspacePickerInputs(
            draft,
            undefined,
            parseRoutableExecutionHostId(target.hostId)?.id
          )
        : customAgentLaunchInputs(draft))
    return {
      agent,
      surface,
      target,
      draft: pickIsForTarget ? draft : pickerDraftForOtherProject(draft),
      launch: pickIsForTarget ? inputs : pickerInputsForOtherProject(inputs)
    }
  }, [quickAgentPick, startsVm, target, pickIsForTarget, pickIsForHost])
  const activePick = scopedPick?.agent === quickAgent ? scopedPick : undefined
  // A pick from another host drops its surface, but a custom agent only runs as a chat.
  const quickAgentSurface =
    activePick?.surface ?? (quickAgent && !isTuiAgent(quickAgent) ? 'chat' : undefined)
  const launchSelection = observation.selectionFor(quickAgent, quickAgentSurface)
  const readPickerInputs = useCallback(
    (): QuickWorkspacePickerInputs => activePick?.launch ?? {},
    [activePick]
  )
  const { choice } = launchSelection
  const rememberPick = useCallback(
    (chatModel: string | undefined) =>
      rememberNewChatPick(choice, activePick?.launch?.launchInputs, chatModel),
    [activePick, choice]
  )

  const agreeToLaunch = useAgreedQuickWorkspacePickerInputs({
    scope: contextKey,
    agent: activePick?.draft?.surface === 'chat' ? activePick.agent : undefined,
    inputs: activePick?.launch,
    readCatalog: () => {
      const choice = launchSelection.choice
      const executionHostId = choice?.executionHostId
      if (
        activePick?.agent !== 'gajae-code' ||
        activePick.draft?.surface !== 'chat' ||
        choice?.route !== 'structured-native-chat' ||
        pairing.pending ||
        !executionHostId
      ) {
        return undefined
      }
      const host = structuredAgentSessionTargetForHost(executionHostId)
      if (!host) {
        return undefined
      }
      const { worktreeId } = launchWorkspace
      const repo =
        !worktreeId && repoId
          ? useAppStore
              .getState()
              .repos.find((row) => repoMatchesHostIdentity(row, repoId, executionHostId))
          : undefined
      const selector = worktreeId ? `id:${worktreeId}` : repo ? `path:${repo.path}` : undefined
      return savedAgentPickerAnswer(host, activePick.agent, selector)
    }
  })

  const handleQuickAgentChange = useCallback(
    (
      agent: string | null,
      surface?: AgentLaunchSurface,
      draft?: AgentPickerDraft,
      entry?: AgentPickerEntry
    ) => {
      const launch =
        draft && target
          ? !agent || isTuiAgent(agent)
            ? quickWorkspacePickerInputs(
                draft,
                entry,
                parseRoutableExecutionHostId(target.hostId)?.id
              )
            : customAgentLaunchInputs(draft)
          : undefined
      setSelection({ pick: { agent, surface, target, draft, launch }, saved: false })
    },
    [target]
  )

  return {
    observation,
    launchWorkspace,
    agentPreferences,
    quickAgent,
    /** What the user picked, for a draft to keep; undefined while the default stands. */
    readAgentPick: (): ComposerAgentPick | undefined => {
      // Keep the original setup while its project or pairing is still loading.
      if (
        quickAgentPick &&
        original &&
        ((original.projectId && !noProject.selected && cardProps.selectedProjectId === null) ||
          (original.hostId === hostId && pairing.pending))
      ) {
        const { agent, surface, draft, launch } = quickAgentPick
        return { agent, surface, target: original, draft, launch }
      }
      return scopedPick
    },
    chipAgentIds,
    pickerDraft: activePick?.draft,
    readPickerInputs,
    rememberPick,
    agreeToLaunch,
    launchSelection,
    handleQuickAgentChange,
    agentSurfaceRows: agentRows
      ? {
          model: observation.model,
          selection: launchSelection,
          surface: quickAgentSurface,
          contextKey,
          onPick: handleQuickAgentChange
        }
      : undefined
  }
}
