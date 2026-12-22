import { getAgentSessionOptionLaunchCatalog } from '../../agent-session/options/agent-session-option-catalog'
import type { SessionOptionDescriptor } from '../../native-chat/input/native-chat-session-options'
import { tokenizeStartupCommand } from '../startup/tui-agent-startup-shell'
import { agentPickerArgumentsKnown } from './agent-launch-picker-authority'
import { agentPickerPanelArguments } from './agent-launch-picker-arguments'
import { agentPickerModelMenu } from './agent-launch-picker-catalog'
import { agentPickerEffectiveChoices } from './agent-launch-picker-effective-choices'
import type { AgentPickerDraft, AgentPickerEntry } from './agent-launch-picker'

export type CodexChatPickDefaultsOptions = {
  /** In-chat switcher omits the synthetic Default effort stop, so a model switch shows the new model's default effort. */
  ignoreEffortDelegation?: boolean
}

// Codex inherits process-wide effort and speed on omission, even for a different model.
export function codexChatPickDefaults(
  entry: AgentPickerEntry,
  draft: AgentPickerDraft,
  options?: CodexChatPickDefaultsOptions
): Record<string, string> {
  const model = draft.choices.model
  if (
    entry.agent !== 'codex' ||
    !model ||
    entry.textGeneration ||
    entry.structuredDefaultsPending ||
    entry.structuredDefaultsUnread ||
    draft.delegated?.includes('model')
  ) {
    return {}
  }
  const chatDraft: AgentPickerDraft = { ...draft, surface: 'chat' }
  // Chat launches read saved Settings Arguments on the host, never the terminal-lane draft.arguments.
  const settingsArgsDraft: AgentPickerDraft = {
    ...chatDraft,
    arguments: undefined,
    pendingArguments: undefined
  }
  if (!agentPickerArgumentsKnown(entry, settingsArgsDraft)) {
    return {}
  }
  const effective = agentPickerEffectiveChoices(entry, chatDraft).options
  const codexOptions = getAgentSessionOptionLaunchCatalog('codex')?.unknownModelOptions ?? []
  const argsView = agentPickerPanelArguments(entry, settingsArgsDraft)
  const rawArgs = argsView.context.source.trim()
  const parsedShells =
    rawArgs.length > 0
      ? (['posix', 'powershell', 'cmd'] as const)
          .map((shell) => tokenizeStartupCommand(rawArgs, shell))
          .filter((parsed) => parsed.ok)
      : []
  const ownedByArgs = (key: string) => {
    if (
      argsView.context.analysis.opaqueKeys.has(key) ||
      argsView.context.literalKeys.includes(key) ||
      argsView.context.analysis.occurrences.some((item) => item.key === key)
    ) {
      return true
    }
    if (!rawArgs.length) {
      return false
    }
    if (parsedShells.length === 0) {
      return true
    }
    const removeArgs = codexOptions.find((option) => option.id === key)?.apply.removeAgentArgs
    return parsedShells.some((parsed) => {
      const kept = removeArgs?.(parsed.tokens)
      return (
        kept !== undefined &&
        (kept.length !== parsed.tokens.length ||
          kept.some((token, index) => token !== parsed.tokens[index]))
      )
    })
  }
  const listed =
    entry.catalog.origin !== 'unknown'
      ? entry.catalog.models.find((row) => row.id === model)
      : undefined
  const defaults: Record<string, string> = {}

  // A profile supplies its own effort unless the launch explicitly picks one.
  const profileSelected =
    draft.codexProfile !== undefined || Boolean(draft.choices.options?.profile)
  if (!profileSelected && !ownedByArgs('effort')) {
    if (effective?.effort !== undefined) {
      defaults.effort = effective.effort
    } else if (
      listed &&
      (options?.ignoreEffortDelegation || !draft.delegated?.includes('effort'))
    ) {
      const effort = agentPickerModelMenu(entry, 'chat', { model }).descriptors.find(
        (row) => row.id === 'effort'
      )
      if (
        effort?.valueSource === 'default' &&
        effort.kind.type === 'select' &&
        effort.kind.currentValue &&
        effort.settable
      ) {
        defaults.effort = effort.kind.currentValue
      }
    }
  }

  if (!ownedByArgs('serviceTier') && !ownedByArgs('fastMode')) {
    if (effective?.serviceTier !== undefined) {
      defaults.serviceTier = effective.serviceTier
    } else if (
      effective?.fastMode === undefined &&
      listed?.serviceTiers?.length &&
      !listed.defaultFastMode &&
      entry.catalog.origin !== 'unknown' &&
      entry.catalog.models.some((row) => row.defaultFastMode)
    ) {
      defaults.serviceTier = 'default'
    }
  }

  return defaults
}

export function codexLiveSwitchDefaults(
  entry: AgentPickerEntry,
  chat: AgentPickerDraft,
  liveModel: SessionOptionDescriptor,
  live: readonly SessionOptionDescriptor[]
): Record<string, string> {
  const currentModel =
    liveModel.kind.type === 'select'
      ? (liveModel.fallbackModel ?? liveModel.kind.currentValue)
      : undefined
  if (chat.choices.model === undefined || chat.choices.model === currentModel) {
    return {}
  }
  return Object.fromEntries(
    Object.entries(codexChatPickDefaults(entry, chat, { ignoreEffortDelegation: true })).filter(
      ([key]) => {
        const row = live.find((candidate) => candidate.id === key)
        return !row || row.valueSource === 'default' || row.valueSource === 'unknown'
      }
    )
  )
}
