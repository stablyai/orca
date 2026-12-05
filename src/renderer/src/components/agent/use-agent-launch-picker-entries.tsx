import { useCallback, useMemo } from 'react'
import { Terminal } from 'lucide-react'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { agentPickerBlankTerminalMatches } from '@/lib/agent-catalog/agent-picker-search'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  filterUsableAgentPickerEntries,
  type AgentPickerEntry
} from '../../../../shared/agent-launch/picker/agent-launch-picker'
import type { AgentPickerChoice } from './agent-picker-search-rows'
import type { NewTabAgentMenuModel } from './launch-menu/new-tab-agent-menu-model'
import { useAgentLaunchPickerInventory } from './use-agent-launch-picker-inventory'

export function useAgentLaunchPickerEntries({
  worktreeId,
  model,
  observe,
  selected,
  agent,
  suppliedEntries,
  defaultAgent,
  onSetDefault,
  onSelectBlankTerminal,
  onClose,
  onOpenAgentSettings
}: {
  worktreeId: string | undefined
  model: NewTabAgentMenuModel
  observe: boolean
  selected: AgentPickerEntry['agent'] | undefined
  agent: AgentPickerEntry['agent'] | null
  suppliedEntries: AgentPickerEntry[] | undefined
  defaultAgent?: AgentPickerEntry['agent'] | 'blank' | null
  onSetDefault?: (agent: AgentPickerEntry['agent'] | 'blank') => void
  onSelectBlankTerminal?: () => void
  onClose: () => void
  onOpenAgentSettings: (() => void) | undefined
}) {
  const t = useTranslate()
  const desktopDisabledAgents = useAppStateValue((s) => s.settings?.disabledTuiAgents)
  const openSettingsPage = useAppStore((s) => s.openSettingsPage)
  const openSettingsTarget = useAppStore((s) => s.openSettingsTarget)
  const observedEntries = useAgentLaunchPickerInventory(worktreeId, model, observe, selected, {
    usableOnly: true
  })
  const entries = useMemo(() => {
    if (suppliedEntries) {
      return suppliedEntries
    }
    if (model.state !== 'settled') {
      return observedEntries
    }
    const disabledAgents = model.pickerContext
      ? model.pickerContext.settings?.disabledTuiAgents
      : desktopDisabledAgents
    const selectedRows = agent ? model.rows.filter((row) => row.agent === agent) : undefined
    return filterUsableAgentPickerEntries(observedEntries, {
      disabled: disabledAgents,
      selectedAgent: agent,
      selectedRows,
      detectionFailed: model.detection.detectionFailed,
      label: getAgentLabel,
      executionHostId:
        parseExecutionHostId(model.pickerContext?.executionHostId)?.id ??
        selectedRows?.[0]?.executionHostId ??
        model.rows[0]?.executionHostId
    })
  }, [suppliedEntries, model, observedEntries, desktopDisabledAgents, agent])
  const handleOpenAgentSettings = useCallback(() => {
    onClose()
    if (onOpenAgentSettings) {
      onOpenAgentSettings()
      return
    }
    openSettingsTarget({ pane: 'agents', repoId: null })
    openSettingsPage()
  }, [onClose, onOpenAgentSettings, openSettingsPage, openSettingsTarget])
  const emptyMessage =
    model.state === 'settled' && (model.detection.detectedIds?.length ?? 0) > 0
      ? t('auto.components.tab.bar.QuickLaunchButton.8dea9b5cdf', 'No enabled agents')
      : t('auto.components.tab.bar.QuickLaunchButton.e518f544b1', 'No agents detected')
  const blankTerminal: AgentPickerChoice | undefined = onSelectBlankTerminal
    ? {
        id: 'blank',
        label: t('auto.components.agent.AgentCombobox.986f946354', 'Blank Terminal'),
        icon: <Terminal className="size-4" />,
        checked: agent === null,
        matches: agentPickerBlankTerminalMatches,
        isDefault: defaultAgent === 'blank',
        onSetDefault: onSetDefault ? () => onSetDefault('blank') : undefined,
        onSelect: () => {
          onSelectBlankTerminal()
          onClose()
        }
      }
    : undefined
  const closeChoice = (choice: AgentPickerChoice): AgentPickerChoice => ({
    ...choice,
    onSelect: () => {
      choice.onSelect()
      onClose()
    }
  })
  return { entries, emptyMessage, blankTerminal, closeChoice, handleOpenAgentSettings }
}
