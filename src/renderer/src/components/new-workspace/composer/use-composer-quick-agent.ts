import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAgentMenuObservation } from '@/components/agent/launch-menu/use-new-tab-agent-menu-rows'
import type { ComposerAgentRows } from '@/hooks/composer-state/card-projection/composer-agent-rows-target'
import { agentChoicePending } from '@/lib/agent-session/launch/inventory/host-chat-program'
import { useAgentsOfferedForLaunch } from '@/lib/agent-session/launch/inventory/host-chat-program-acquisition'
import type { NewTabAgentMenuModel } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'
import type { AgentLaunchSurface } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import {
  composerLaunchWorkspace,
  pickerDraftForOtherProject,
  pickerInputsForOtherProject,
  quickWorkspacePickerInputs,
  withQuickWorkspaceAgentCopy
} from '@/lib/workspace/creation/quick-workspace-agent-selection'
import { useAppStore } from '@/store/index'
import { useComposerHostPairing } from '@/lib/workspace/creation/composer-host-pairing'
import { parseRoutableExecutionHostId } from '#shared/execution-host/execution-host'
import { useShallow } from '@/store/shallow'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import type { ComposerCardProps } from '@/hooks/useComposerState'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '#shared/agent-launch/picker/agent-launch-picker'
import {
  pickQuickWorkspaceAgent,
  resolveQuickWorkspaceAgentSelection
} from '#shared/agent-launch/catalog/quick-workspace-agent-selection'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { ComposerAgentPick, ComposerModalData } from './composer-modal-data'
import { useComposerAgentPreferences } from './use-composer-agent-preferences'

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

/** Rebuild the inputs for this copy and let its own default decide the surface. */
function pickForCopy(
  agent: TuiAgent,
  agentCopy: string | null,
  target: NonNullable<ComposerAgentPick['target']>,
  draft: AgentPickerDraft | undefined
): ComposerAgentPick {
  const launch =
    draft &&
    quickWorkspacePickerInputs(
      draft,
      undefined,
      parseRoutableExecutionHostId(target.hostId)?.id,
      agentCopy
    )
  return { agent, agentCopy, target, draft, launch }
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
      : modalData.recovery
    return { pick, saved: Boolean(saved) }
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
  const { quickAgent } = resolveQuickWorkspaceAgentSelection({
    quickAgentOverride,
    preferredQuickAgent,
    detectedAgentIds,
    offeredAgentIds,
    keepUnavailableOverride:
      pickedForTarget || Boolean(quickAgentOverride && choicePending(quickAgentOverride)),
    disabledTuiAgents: hostDisabled
  })
  const chipAgentIds =
    offeredAgentIds &&
    new Set([...offeredAgentIds, ...(quickAgent && choicePending(quickAgent) ? [quickAgent] : [])])
  // A fallback agent must neither use nor erase the user's setup for this destination.
  const scopedPick = useMemo((): ComposerAgentPick | undefined => {
    if (!quickAgentPick) {
      return undefined
    }
    const { agent, agentCopy, surface, draft, launch } = quickAgentPick
    // A recipe or pending project can have a copy pick before it has a host.
    if (agentCopy && !original?.hostId && original?.projectId === projectId && !target) {
      return { agent, agentCopy, target: original }
    }
    if (!target || (!pickIsForTarget && !pickIsForHost)) {
      return { agent }
    }
    if (!draft) {
      return { agent, agentCopy, surface, target }
    }
    const executionHostId = parseRoutableExecutionHostId(target.hostId)?.id
    const inputs =
      launch ?? quickWorkspacePickerInputs(draft, undefined, executionHostId, agentCopy)
    return {
      agent,
      agentCopy,
      surface,
      target,
      draft: pickIsForTarget ? draft : pickerDraftForOtherProject(draft),
      launch: pickIsForTarget ? inputs : pickerInputsForOtherProject(inputs)
    }
  }, [quickAgentPick, target, pickIsForTarget, pickIsForHost, original, projectId])
  const activePick = scopedPick?.agent === quickAgent ? scopedPick : undefined
  const quickAgentSurface = activePick?.surface
  const agentCopy = activePick?.agentCopy ?? null
  const launchSelection = observation.selectionFor(quickAgent, quickAgentSurface, {
    copyId: agentCopy
  })
  const readPickerInputs = useCallback(
    () => withQuickWorkspaceAgentCopy(activePick?.launch ?? {}, agentCopy),
    [activePick, agentCopy]
  )

  const handleQuickAgentChange = useCallback(
    (
      agent: TuiAgent | null,
      surface?: AgentLaunchSurface,
      draft?: AgentPickerDraft,
      entry?: AgentPickerEntry
    ) => {
      const copy = agent === quickAgent ? agentCopy : null
      const launch =
        draft &&
        target &&
        quickWorkspacePickerInputs(
          draft,
          entry,
          parseRoutableExecutionHostId(target.hostId)?.id,
          copy
        )
      setSelection({
        pick: {
          agent,
          agentCopy: copy,
          surface,
          target: target ?? (copy ? { projectId } : undefined),
          draft,
          launch
        },
        saved: false
      })
    },
    [target, agentCopy, quickAgent, projectId]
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
        const { agent, agentCopy, surface, draft, launch } = quickAgentPick
        return { agent, agentCopy, surface, target: original, draft, launch }
      }
      return scopedPick
    },
    chipAgentIds,
    pickerDraft: activePick?.draft,
    readPickerInputs,
    launchSelection,
    handleQuickAgentChange,
    agentCopy,
    onAgentCopyChange: (copy: string | null) => {
      if (!quickAgent) {
        return
      }
      setSelection({
        pick: pickForCopy(quickAgent, copy, target ?? { projectId }, activePick?.draft),
        saved: false
      })
    },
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
