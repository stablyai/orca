// The composer's custom ACP agent pick: chat-only rows under the built-in agents, preselected when
// one is this computer's default. A built-in pick (or Blank Terminal) clears it.

import { useCallback, useState } from 'react'
import { Bot } from 'lucide-react'
import {
  savedCustomAcpDefaultAgent,
  type CustomAcpAgentId,
  type CustomAcpAgentSettings
} from '../../../../../shared/agent-launch/custom-acp/custom-acp-agent'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { NewTabAgentMenuModel } from '@/components/agent/launch-menu/new-tab-agent-menu-model'
import type { AgentPickerChoice } from '@/components/agent/agent-picker-search-rows'
import { useTranslate } from '@/i18n/use-translate'

export type ComposerCustomAgent = {
  /** The custom agent the workspace's chat opens with; null when a built-in (or none) is picked. */
  agent: CustomAcpAgentId | null
  /** Rows the picker lists under its agents. */
  choices: AgentPickerChoice[]
  /** What the closed picker shows while a custom agent is picked. */
  triggerLabel: string | undefined
  clear(): void
}

export function useComposerCustomAgent(args: {
  model: NewTabAgentMenuModel
  /** Folder workspaces start agent CLIs only. */
  folderTarget: boolean
  settings: (CustomAcpAgentSettings & { defaultTuiAgent?: unknown }) | null | undefined
  /** A pick restored when a failed create reopens the composer. */
  recovered: CustomAcpAgentId | undefined
}): ComposerCustomAgent {
  const t = useTranslate()
  // Undefined follows this computer's saved custom default; null means the user picked another.
  const [pick, setPick] = useState<CustomAcpAgentId | null | undefined>(args.recovered)
  const clear = useCallback(() => setPick(null), [])
  const rows =
    args.model.state === 'settled' && !args.folderTarget
      ? (args.model.customAgents ?? []).filter((row) => row.missing !== true)
      : []
  // Custom agents are this computer's settings, so its default applies only to its own workspaces.
  const defaultId = rows.some((row) => row.executionHostId === LOCAL_EXECUTION_HOST_ID)
    ? (savedCustomAcpDefaultAgent(args.settings)?.id ?? null)
    : null
  const wanted = pick === undefined ? defaultId : pick
  const selected = rows.find((row) => row.agent === wanted) ?? null
  const chatTag = t('agentPicker.chatTag', '(Chat)')
  return {
    agent: selected?.agent ?? null,
    choices: rows.map((row) => ({
      id: row.agent,
      label: `${row.label} ${chatTag}`,
      icon: <Bot className="size-4" />,
      isDefault: row.agent === defaultId,
      checked: row.agent === selected?.agent,
      // Over the agent rail, where the closed field's pick is found.
      leading: true,
      onSelect: () => setPick(row.agent)
    })),
    triggerLabel: selected ? `${selected.label} ${chatTag}` : undefined,
    clear
  }
}
