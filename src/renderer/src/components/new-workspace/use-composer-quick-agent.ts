import { useMemo } from 'react'
import { useOrcaCloudAgentPickerStatusLabels } from '@/lib/orca-cloud/orca-cloud-agent-picker-status'
import { useAppStore } from '@/store/index'
import { agentChoicePending } from '@/lib/agent-session/launch/inventory/host-chat-program'
import { useAgentsOfferedForLaunch } from '@/lib/agent-session/launch/inventory/host-chat-program-acquisition'
import { composerLaunchWorkspace } from '@/lib/workspace/creation/quick-workspace-agent-selection'
import {
  pickQuickWorkspaceAgent,
  resolveQuickWorkspaceAgentSelection
} from '../../../../shared/agent-launch/catalog/quick-workspace-agent-selection'
import {
  ORCA_CLOUD_AGENT_IDS,
  orcaCloudAgentMenuModel,
  pickOrcaCloudAgent
} from '@/lib/orca-cloud/orca-cloud-agent-picker'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { NewTabAgentMenuSettings } from '../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import type { AgentPickerDefaultSettings } from '../../../../shared/agent-launch/picker/agent-launch-picker-defaults'
import { isOrcaCloudSelection } from './run-target/run-target-options'
import type { NewWorkspaceComposerCardProps } from './composer/new-workspace-composer-card-props'

type ComposerQuickAgentProps = Pick<
  NewWorkspaceComposerCardProps,
  | 'agentRows'
  | 'detectedAgentIds'
  | 'repoId'
  | 'selectedRepoIsGit'
  | 'selectedRepoExecutionHostId'
  | 'ephemeralVmRecipes'
  | 'selectedEphemeralVmRecipeId'
>

/** The composer's agent: the user's pick when the launch host can start it, else the default. */
export function useComposerQuickAgent(
  cardProps: ComposerQuickAgentProps,
  settings: (NewTabAgentMenuSettings & AgentPickerDefaultSettings) | null | undefined,
  quickAgentOverride: TuiAgent | null | undefined,
  setQuickAgentOverride: (agent: TuiAgent | null | undefined) => void,
  /** The picker rows' host list (a paired server's, or this client's while it hasn't stated one). */
  hostPreferences: { disabledTuiAgents: Iterable<unknown> | null | undefined; inherited: boolean }
) {
  // The picker rows' workspace when known, so the offered list and the rows read one host.
  const launchWorkspace =
    cardProps.agentRows?.target.workspace ?? composerLaunchWorkspace(cardProps)
  const hostOfferedAgentIds = useAgentsOfferedForLaunch(launchWorkspace, cardProps.detectedAgentIds)
  // Orca Cloud has no VM yet: the image's agents are its inventory, never this desktop's CLIs.
  const orcaCloud = isOrcaCloudSelection(cardProps)
  const orcaCloudModel = useMemo(
    () => (orcaCloud ? orcaCloudAgentMenuModel(settings) : null),
    [orcaCloud, settings]
  )
  const detectedAgentIds = orcaCloud ? ORCA_CLOUD_AGENT_IDS : cardProps.detectedAgentIds
  const offeredAgentIds = orcaCloud ? ORCA_CLOUD_AGENT_IDS : hostOfferedAgentIds
  const detected = detectedAgentIds ? [...detectedAgentIds] : null
  const choicePending = (agent: TuiAgent): boolean =>
    !orcaCloud && agentChoicePending(useAppStore.getState(), agent, launchWorkspace, detected)
  // Orca Cloud follows this client's settings. Elsewhere the rows' host list governs picks; until a
  // paired server states it, preselect by this client's list.
  const disabledTuiAgents = orcaCloud
    ? settings?.disabledTuiAgents
    : hostPreferences.disabledTuiAgents
  const preselectDisabledTuiAgents =
    orcaCloud || hostPreferences.inherited ? settings?.disabledTuiAgents : disabledTuiAgents
  // Pending discovery preserves the existing catalog fallback; current facts settle the default.
  const preferredQuickAgent = orcaCloud
    ? pickOrcaCloudAgent(settings?.defaultTuiAgent, settings?.disabledTuiAgents)
    : pickQuickWorkspaceAgent(
        settings?.defaultTuiAgent,
        detectedAgentIds,
        preselectDisabledTuiAgents,
        offeredAgentIds,
        choicePending
      )
  // An explicit pick stays valid where it opens as a chat without its CLI.
  const resolved = resolveQuickWorkspaceAgentSelection({
    quickAgentOverride,
    preferredQuickAgent,
    detectedAgentIds,
    offeredAgentIds,
    selectedChoiceUnresolved: Boolean(quickAgentOverride && choicePending(quickAgentOverride)),
    disabledTuiAgents
  })
  // Repair invalid picks before children render them. Orca Cloud only derives its agent, so a
  // local-only pick returns when the user switches back to a host that has it.
  if (!orcaCloud && resolved.quickAgentOverride !== quickAgentOverride) {
    setQuickAgentOverride(resolved.quickAgentOverride)
  }
  const quickAgent = resolved.quickAgent
  // Chips list offered agents, keeping a pick whose chat is still being learned.
  const chipAgentIds =
    offeredAgentIds &&
    new Set([...offeredAgentIds, ...(quickAgent && choicePending(quickAgent) ? [quickAgent] : [])])
  // Orca Cloud adds nothing to the dialog: an agent it can't run falls back silently; the
  // picker shows what will start.
  const agentNotice: string | undefined = undefined
  // Inside the open menu only, which image agents a cloud workspace can run as-is.
  const statusLabels = useOrcaCloudAgentPickerStatusLabels(orcaCloud)
  return {
    orcaCloud,
    orcaCloudModel,
    launchWorkspace,
    quickAgent,
    chipAgentIds,
    agentNotice,
    statusLabels
  }
}
