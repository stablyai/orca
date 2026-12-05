import { useCallback, useState } from 'react'
import {
  isUnresolvedOwnerHostId,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { NewTabAgentMenuModel } from '@/components/agent/launch-menu/new-tab-agent-menu-model'
import type { ComposerModalData } from './composer-modal-data'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchSurface } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '../../../../../shared/agent-launch/picker/agent-launch-picker'

type QuickAgentPickState = Omit<NonNullable<ComposerModalData['recovery']>, 'note'>
type QuickAgentObservation = {
  model: NewTabAgentMenuModel
  contextKey: string
  hostCapabilities?: readonly string[] | null
}

/** Hosts whose models New workspace can list and whose create accepts the picks: this computer and
 *  paired servers advertising worktree create agent options (excluding folder groups and SSH). */
export function newWorkspaceAgentSetupHost(
  executionHostId: string | undefined,
  hostCapabilities?: readonly string[] | null,
  isFolderWorkspaceTarget = false
): boolean {
  const host = parseExecutionHostId(executionHostId)
  if (host?.kind === 'local') {
    return true
  }
  return (
    host?.kind === 'runtime' &&
    !isUnresolvedOwnerHostId(executionHostId) &&
    !isFolderWorkspaceTarget &&
    hostCapabilities?.includes(WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY) === true
  )
}

export function newWorkspaceAgentSetupDisabled(
  observation: Pick<QuickAgentObservation, 'model' | 'hostCapabilities'>,
  isFolderWorkspaceTarget = false
): boolean {
  return (
    observation.model.state !== 'settled' ||
    !newWorkspaceAgentSetupHost(
      observation.model.pickerContext?.executionHostId,
      observation.hostCapabilities,
      isFolderWorkspaceTarget
    )
  )
}

/** Stable host-ownership key for explicit Chat/Terminal surface picks: survives project switches
 *  and reconnects on the same host, resets when switching hosts or re-pairing a runtime. */
export function quickAgentSurfaceScopeKey(model: NewTabAgentMenuModel): string | undefined {
  if (model.state !== 'settled' || !model.pickerContext) {
    return undefined
  }
  const { executionHostId, pairingRevision, runtimeId } = model.pickerContext
  return JSON.stringify([executionHostId, pairingRevision ?? null, runtimeId ?? null])
}

/** Stable workspace+host-ownership key for model/effort drafts: survives same-runtime transport
 *  reconnects (hostContactEpoch bumps) while resetting on project, host, or runtime changes. */
export function quickAgentDraftScopeKey(model: NewTabAgentMenuModel): string | undefined {
  if (model.state !== 'settled' || !model.pickerContext) {
    return undefined
  }
  const { workspace, launchCwd, executionHostId, pairingRevision, runtimeId } = model.pickerContext
  return JSON.stringify([
    workspace,
    launchCwd ?? null,
    executionHostId,
    pairingRevision ?? null,
    runtimeId ?? null
  ])
}

export function createQuickAgentPick(
  agent: TuiAgent | null,
  surface: AgentLaunchSurface | undefined,
  draft: AgentPickerDraft | undefined,
  entry: AgentPickerEntry | undefined,
  contextKey: string,
  draftScopeKey: string | undefined,
  surfaceScopeKey: string | undefined
): QuickAgentPickState {
  return { agent, surface, draft, entry, contextKey, draftScopeKey, surfaceScopeKey }
}

/** Scope draft/entry to the workspace+host owner (surviving reconnects, cleared when setup is off)
 *  and explicit surface to the same host owner. */
export function resolveQuickAgentPick(
  pick: QuickAgentPickState,
  quickAgent: TuiAgent | null,
  contextKey: string,
  draftScopeKey: string | undefined,
  surfaceScopeKey: string | undefined,
  setupDisabled = false
): Pick<QuickAgentPickState, 'draft' | 'entry' | 'surface'> {
  if (pick.agent !== quickAgent) {
    return {}
  }
  const sameContext = pick.contextKey === contextKey
  const sameDraftScope =
    pick.draftScopeKey !== undefined && draftScopeKey !== undefined
      ? pick.draftScopeKey === draftScopeKey
      : sameContext
  const sameHost =
    pick.surfaceScopeKey !== undefined && surfaceScopeKey !== undefined
      ? pick.surfaceScopeKey === surfaceScopeKey
      : sameContext
  return {
    ...(!setupDisabled && sameDraftScope ? { draft: pick.draft, entry: pick.entry } : {}),
    ...(sameHost ? { surface: pick.surface } : {})
  }
}

export function useQuickAgentPick(
  initial: ComposerModalData['recovery'],
  quickAgent: TuiAgent | null,
  observation: Pick<QuickAgentObservation, 'model' | 'contextKey'>,
  onAgentChange: (agent: TuiAgent | null) => void,
  setupDisabled = false
) {
  const [quickAgentPick, setQuickAgentPick] = useState<QuickAgentPickState>(
    initial ?? { agent: null }
  )
  const draftScopeKey = quickAgentDraftScopeKey(observation.model)
  const surfaceScopeKey = quickAgentSurfaceScopeKey(observation.model)
  const resolved = resolveQuickAgentPick(
    quickAgentPick,
    quickAgent,
    observation.contextKey,
    draftScopeKey,
    surfaceScopeKey,
    setupDisabled
  )
  const onPick = useCallback(
    (
      agent: TuiAgent | null,
      surface?: AgentLaunchSurface,
      draft?: AgentPickerDraft,
      entry?: AgentPickerEntry
    ) => {
      onAgentChange(agent)
      setQuickAgentPick(
        createQuickAgentPick(
          agent,
          surface,
          draft,
          entry,
          observation.contextKey,
          draftScopeKey,
          surfaceScopeKey
        )
      )
    },
    [onAgentChange, observation.contextKey, draftScopeKey, surfaceScopeKey]
  )
  return { quickAgentPick, resolved, onPick }
}
