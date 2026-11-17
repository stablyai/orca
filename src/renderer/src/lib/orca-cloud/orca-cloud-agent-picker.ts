import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { pickTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import {
  buildNewTabAgentMenuRows,
  type NewTabAgentMenuSettings
} from '../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import {
  ORCA_CLOUD_DEFAULT_AGENT,
  ORCA_CLOUD_IMAGE_AGENTS,
  isOrcaCloudImageAgent
} from '../../../../shared/hosted-sandbox/orca-cloud-image-agents'
import type { AgentPickerDefaultSettings } from '../../../../shared/agent-launch/picker/agent-launch-picker-defaults'
import type { NewTabAgentMenuModel } from '@/components/agent/launch-menu/new-tab-agent-menu-model'

/**
 * The agents an Orca Cloud workspace can start before its VM exists: the image ships them, so the
 * composer treats them as installed instead of asking this desktop which CLIs it has.
 */
export const ORCA_CLOUD_AGENT_IDS: ReadonlySet<TuiAgent> = new Set(ORCA_CLOUD_IMAGE_AGENTS)

/** The user's default when the image ships it (or Blank Terminal), else the cloud default. */
export function pickOrcaCloudAgent(
  preferred: TuiAgent | 'blank' | null | undefined,
  disabledTuiAgents?: Iterable<unknown> | null
): TuiAgent | null {
  const start =
    preferred === 'blank' || (preferred && isOrcaCloudImageAgent(preferred))
      ? preferred
      : ORCA_CLOUD_DEFAULT_AGENT
  return pickTuiAgent(start, ORCA_CLOUD_IMAGE_AGENTS, disabledTuiAgents)
}

/**
 * Stands in for the VM's host before it exists. It names no host, so the picker's per-agent setup
 * offers the built-in model and option catalog instead of asking this computer's CLIs.
 */
export const ORCA_CLOUD_PICKER_HOST = 'orca-cloud'

/**
 * Picker rows for the Orca Cloud image. Terminal only: whether an agent's chat runs on the VM is
 * not knowable before the VM exists, and the terminal is what create launches there today.
 */
export function orcaCloudAgentMenuModel(
  settings: (NewTabAgentMenuSettings & AgentPickerDefaultSettings) | null | undefined
): Extract<NewTabAgentMenuModel, { state: 'settled' }> {
  const detectedIds: TuiAgent[] = [...ORCA_CLOUD_IMAGE_AGENTS]
  return {
    state: 'settled',
    pickerContext: {
      workspace: { kind: 'git-worktree' },
      executionHostId: ORCA_CLOUD_PICKER_HOST,
      settings: settings ?? null,
      key: ORCA_CLOUD_PICKER_HOST
    },
    rows: buildNewTabAgentMenuRows({
      settings,
      detectedOnHost: detectedIds,
      chatAgents: [],
      hostChatAnswer: () => 'no-chats',
      chatProgram: () => 'unknown'
    }),
    detection: {
      detectedIds,
      isLoading: false,
      detectionFailed: false,
      isRefreshing: false,
      needsServerUpdate: false,
      refresh: async () => detectedIds
    },
    defaultTuiAgent: settings?.defaultTuiAgent
  }
}
