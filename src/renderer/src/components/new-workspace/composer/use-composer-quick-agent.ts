import { useCallback, useMemo, useState } from 'react'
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
  quickWorkspacePickerInputs
} from '@/lib/workspace/creation/quick-workspace-agent-selection'
import { useAppStore } from '@/store/index'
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

type QuickAgentPick = Omit<ComposerAgentPick, 'launch'> & {
  entry?: AgentPickerEntry
  /** The project and computer it was picked for. */
  contextKey?: string
  hostKey?: string
  /** From a saved draft, which knows what the pick launches with but not the menu it came from. */
  saved?: Pick<ComposerAgentPick, 'launch'> & { settled?: true }
}

function savedPick({ agent, surface, draft, launch }: ComposerAgentPick): QuickAgentPick {
  return { agent, surface, draft, saved: { launch } }
}

function listedAgents(model: NewTabAgentMenuModel): Set<TuiAgent> | null {
  const detected = model.state === 'settled' ? model.detection.detectedIds : null
  return detected && new Set(detected)
}

/** Which agent the create form would start, from the user's pick or the settled default. */
export function useComposerQuickAgent(
  cardProps: ComposerCardProps,
  {
    resumed,
    reopened,
    initialProjectGroupId,
    initialWorkspaceTarget
  }: Pick<
    ComposerModalData,
    'resumed' | 'reopened' | 'initialProjectGroupId' | 'initialWorkspaceTarget'
  >,
  /** Set for a thread without a project, which runs on Home's machine. */
  homeAgentRows: ComposerAgentRows | null,
  /** That machine cannot run one now; the pick waits for one that can. */
  homeBlocked = false
) {
  // User picks outrank newly detected preferences. Derive from an override so detection stays current without an effect-driven extra commit.
  const [quickAgentOverride, setQuickAgentOverride] = useState<TuiAgent | null | undefined>(
    resumed?.agent?.agent
  )
  const agentRows = homeBlocked ? null : (homeAgentRows ?? cardProps.agentRows)
  const observation = useAgentMenuObservation(
    agentRows?.target ?? null,
    Boolean(agentRows),
    agentRows?.detectionTarget
  )
  // A machine made on create is not known yet, so nothing is on the same one as it.
  const hostKey = agentRows ? observation.hostKey : undefined
  const detectedAgentIds = homeAgentRows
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
  // Why keyed by agent: a fallback agent must not carry the pick's surface.
  const [quickAgentPick, setQuickAgentPick] = useState<QuickAgentPick>(
    resumed?.agent ? savedPick(resumed.agent) : { agent: null }
  )
  const [originalProject] = useState(
    initialProjectGroupId
      ? `project-group:${initialProjectGroupId}`
      : (initialWorkspaceTarget?.projectId ?? cardProps.selectedProjectId)
  )
  const awaitingProject = originalProject !== null && cardProps.selectedProjectId === null
  const { saved } = quickAgentPick
  if (
    saved &&
    !saved.settled &&
    !awaitingProject &&
    originalProject !== cardProps.selectedProjectId
  ) {
    setQuickAgentPick({ agent: quickAgentPick.agent })
  } else if (
    saved &&
    !saved.settled &&
    !awaitingProject &&
    agentRows &&
    observation.model.state === 'settled'
  ) {
    // The form reopens on the project it was left on, so this is the menu the pick belongs to.
    setQuickAgentPick({
      ...quickAgentPick,
      contextKey: observation.contextKey,
      hostKey,
      saved: { ...saved, settled: true }
    })
  }
  const pickIsForTarget =
    homeBlocked ||
    quickAgentPick.contextKey === observation.contextKey ||
    (saved && !saved.settled) === true
  // Detection can briefly omit the picked CLI; selectionFor blocks Create until it returns.
  const pickedForTarget =
    // For a draft from before a restart it can be gone for good.
    (!saved || reopened) && quickAgentPick.agent === quickAgentOverride && pickIsForTarget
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
  const pickedDraft = quickAgentPick.agent === quickAgent ? quickAgentPick.draft : undefined
  const pickIsForHost = hostKey !== undefined && quickAgentPick.hostKey === hostKey
  const pickerDraft = useMemo(
    () =>
      pickIsForTarget
        ? pickedDraft
        : pickIsForHost && pickedDraft
          ? pickerDraftForOtherProject(pickedDraft)
          : undefined,
    [pickedDraft, pickIsForTarget, pickIsForHost]
  )
  const quickAgentSurface = quickAgentPick.agent === quickAgent ? quickAgentPick.surface : undefined
  const launchSelection = observation.selectionFor(quickAgent, quickAgentSurface)
  const executionHostId = launchSelection.choice?.executionHostId
  const readPickerInputs = useCallback(() => {
    const launch = pickerDraft && saved?.launch
    return launch
      ? pickIsForTarget
        ? launch
        : pickerInputsForOtherProject(launch)
      : // The entry's saved defaults are the computer's, so they hold for its other projects.
        quickWorkspacePickerInputs(pickerDraft, quickAgentPick.entry, executionHostId)
  }, [pickerDraft, pickIsForTarget, saved, quickAgentPick.entry, executionHostId])

  const handleQuickAgentChange = useCallback(
    (
      agent: TuiAgent | null,
      surface?: AgentLaunchSurface,
      draft?: AgentPickerDraft,
      entry?: AgentPickerEntry
    ) => {
      setQuickAgentOverride(agent)
      setQuickAgentPick({
        agent,
        surface,
        draft,
        entry,
        contextKey: observation.contextKey,
        hostKey
      })
    },
    [observation.contextKey, hostKey, setQuickAgentOverride, setQuickAgentPick]
  )

  return {
    observation,
    launchWorkspace,
    agentPreferences,
    quickAgent,
    /** What the user picked, for a draft to keep; undefined while the default stands. */
    readAgentPick: (): ComposerAgentPick | undefined =>
      quickAgentOverride === undefined
        ? undefined
        : {
            agent: quickAgentOverride,
            surface: quickAgentPick.surface,
            draft: pickerDraft,
            launch: pickerDraft && readPickerInputs()
          },
    chipAgentIds,
    pickerDraft,
    readPickerInputs,
    launchSelection,
    handleQuickAgentChange,
    agentSurfaceRows: agentRows
      ? {
          model: observation.model,
          selection: launchSelection,
          surface: quickAgentSurface,
          contextKey: observation.contextKey,
          onPick: handleQuickAgentChange
        }
      : undefined
  }
}
