import { useMemo } from 'react'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { listAgentMenuRows } from '#shared/agent-launch/picker/agent-launch-picker-listing'
import type {
  AgentPickerDraft,
  AgentPickerModel
} from '#shared/agent-launch/picker/agent-launch-picker'
import type { NewTabAgentMenuRow } from '#shared/agent-launch/picker/agent-launch-picker-rows'
import { customChatChoice, useCustomChatModels } from '@/components/agent/custom-chat-picker'
import type { AgentPickerChoice } from '@/components/agent/agent-picker-search-rows'
import type { AgentComboboxSurfaceRows } from '@/components/agent/agent-combobox-surface-items'

type CustomChatRow = Extract<NewTabAgentMenuRow, { kind: 'chat' }>

/** Ready custom ACP chat agents as picker choices, with their host model lists. */
export function useComposerCustomChatChoices({
  agentSurfaceRows,
  quickAgent,
  agentPickerDraft,
  onQuickAgentChange
}: {
  agentSurfaceRows?: AgentComboboxSurfaceRows
  quickAgent: string | null
  agentPickerDraft?: AgentPickerDraft
  onQuickAgentChange: (
    agent: string | null,
    surface?: AgentComboboxSurfaceRows['surface'],
    draft?: AgentPickerDraft
  ) => void
}): AgentPickerChoice[] {
  const model = agentSurfaceRows?.model
  const pickerContext = model?.state === 'settled' ? model.pickerContext : undefined
  const customRows = useMemo(() => {
    if (!model || model.state !== 'settled') {
      return []
    }
    return listAgentMenuRows(model.rows).filter(
      (row): row is CustomChatRow => row.kind === 'chat' && row.custom === true && !row.setup
    )
  }, [model])
  const customAgents = useMemo(() => customRows.map((row) => row.agent), [customRows])
  const customModels = useCustomChatModels(
    {
      executionHostId: pickerContext?.executionHostId,
      active: customRows.length > 0,
      savedOnly: true
    },
    customAgents,
    quickAgent && customAgents.includes(quickAgent) ? quickAgent : undefined
  )
  return useMemo(
    () =>
      customRows.map((row): AgentPickerChoice => {
        const label = row.displayName ?? getAgentLabel(row.agent)
        const selected = quickAgent === row.agent
        const selectedDraft =
          selected && agentPickerDraft?.agent === row.agent ? agentPickerDraft : undefined
        const modelId = selectedDraft?.choices.model
        const effort = selectedDraft?.choices.options?.effort
        const pick = (picked?: AgentPickerModel, pickedEffort?: string): void => {
          const nextModel = picked?.id ?? modelId
          const nextEffort = picked ? pickedEffort : effort
          const draft: AgentPickerDraft = {
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: custom chat drafts only name the agent; launch inputs are built by customAgentLaunchInputs.
            agent: row.agent as AgentPickerDraft['agent'],
            surface: 'chat',
            choices: {
              ...(nextModel ? { model: nextModel } : {}),
              ...(nextEffort ? { options: { effort: nextEffort } } : {})
            }
          }
          onQuickAgentChange(row.agent, 'chat', draft)
        }
        return customChatChoice({
          agent: row.agent,
          label,
          executionHostId: row.executionHostId ?? pickerContext?.executionHostId,
          checked: selected,
          catalog: customModels.get(row.agent),
          model: modelId,
          effort,
          onSelect: () => pick(),
          onPick: (picked, level) => pick(picked, level)
        })
      }),
    [
      customRows,
      customModels,
      quickAgent,
      agentPickerDraft,
      pickerContext?.executionHostId,
      onQuickAgentChange
    ]
  )
}
