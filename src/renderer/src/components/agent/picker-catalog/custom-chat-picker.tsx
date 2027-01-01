import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'
import { DynamicAgentIcon } from '../icons/AgentIcon'
import type { AgentPickerChoice } from '../agent-picker-search-rows'
import { structuredModelEfforts } from '#shared/agent-session/options/model-catalog/structured-agent-session-discovered-model'
import { TEXT_ACTION_DEFAULT_MODEL } from '#shared/agent-launch/picker/agent-launch-picker-text-action'
import type { SessionOptionDescriptor } from '#shared/native-chat/input/native-chat-session-options'
import type { Translate } from '@/i18n/use-translate'
import { recomputeOn } from '@/lib/recompute-on'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import {
  hostModelCatalogAgentGeneration,
  subscribeHostModelCatalogSnapshots
} from '@/runtime/native-chat/model-catalogs/host-model-catalog-snapshots'
import { useEffect, useReducer } from 'react'
import {
  savedAgentPickerAnswer,
  useListedAgentPickerAnswer,
  useSavedAgentPickerAnswers
} from './agent-picker-saved-answers'
import type {
  AgentPickerEntry,
  AgentPickerModel
} from '#shared/agent-launch/picker/agent-launch-picker'

// Why: toLowerCase misses İstanbul, a curly apostrophe, final sigma, and a name macOS stores decomposed.
function customChatNameMatches(name: string, query: string): boolean {
  const trimmed = query.trim()
  if (!trimmed) {
    return true
  }
  return includesComposedSearchText(
    foldSearchText(name),
    toComposedSearchQuery(foldSearchText(trimmed))
  )
}

export function customChatFoldedWordsMatch(haystack: string, query: string): boolean {
  const trimmed = query.trim()
  if (!trimmed) {
    return true
  }
  const folded = foldSearchText(haystack)
  return foldSearchText(trimmed)
    .split(/\s+/)
    .every((word) => includesComposedSearchText(folded, toComposedSearchQuery(word)))
}

export type CustomChatPicker = {
  agent: string
  models: AgentPickerModel[]
  model?: string
  effort?: string
  modelDisabled?: boolean
  live?: { effort?: SessionOptionDescriptor; onEffort: (level: string) => void }
  selectAgent?: () => void
  onPick: (model: AgentPickerModel, effort?: string) => void
}

export function customChatChoice({
  label,
  executionHostId,
  checked,
  catalog,
  onSelect,
  onPick,
  ...chat
}: Omit<CustomChatPicker, 'models'> & {
  label: string
  executionHostId?: string
  checked: boolean
  catalog: AgentPickerEntry['catalog'] | undefined
  onSelect: () => void
}): AgentPickerChoice {
  const { agent } = chat
  const known = catalog?.origin === 'unknown' ? undefined : catalog
  const model =
    chat.model ??
    (!chat.live && known?.listingNamesConfiguredModel
      ? known.models.find((item) => item.isDefault)?.id
      : undefined)
  const iconAt = (size: number) => (
    <DynamicAgentIcon agent={agent} executionHostId={executionHostId} label={label} size={size} />
  )
  return {
    id: `custom:${agent}`,
    label,
    checked,
    icon: iconAt(14),
    iconAt,
    matches: (query) => customChatNameMatches(label, query) || customChatNameMatches(agent, query),
    onSelect,
    customChat: known?.models.length
      ? {
          ...chat,
          model,
          models: known.models,
          onPick(picked, level) {
            // A model pick can retain its own effort, never another model's.
            const keep =
              model === picked.id &&
              structuredModelEfforts(picked).some((item) => item.value === chat.effort)
            onPick(
              picked,
              level === TEXT_ACTION_DEFAULT_MODEL
                ? undefined
                : (level ?? (keep ? chat.effort : undefined))
            )
          }
        }
      : undefined
  }
}

/** Custom chats have host models but no terminal launch profile. Only the selected one may start a listing. */
export function useCustomChatModels(
  scope: { executionHostId?: string; worktree?: string; active: boolean; savedOnly: boolean },
  agents: readonly string[],
  selected: string | undefined
) {
  const { executionHostId, worktree, active, savedOnly } = scope
  const observing = active && Boolean(agents.length)
  const [revision, refresh] = useReducer((value: number) => value + 1, 0)
  useEffect(() => {
    if (!observing) {
      return
    }
    // A refresh can also remove a list or replace the account-level answer.
    refresh()
    return subscribeHostModelCatalogSnapshots(refresh)
  }, [observing])
  const { models, generation } = recomputeOn([revision], () => {
    const models = new Map<string, AgentPickerEntry['catalog']>()
    const generations: number[] = []
    const target = agents.length ? structuredAgentSessionTargetForHost(executionHostId) : null
    if (target) {
      for (const agent of agents) {
        const catalog = savedAgentPickerAnswer(target, agent, worktree)
        if (catalog && catalog.origin !== 'unknown' && catalog.models.length) {
          models.set(agent, catalog)
        }
        generations.push(hostModelCatalogAgentGeneration(target, agent))
      }
    }
    return { models, generation: generations.join(' ') }
  })
  useSavedAgentPickerAnswers(
    active && savedOnly,
    executionHostId,
    worktree,
    agents,
    generation,
    selected
  )
  useListedAgentPickerAnswer(
    active && selected && agents.includes(selected) ? selected : undefined,
    executionHostId,
    worktree
  )
  return models
}

export function customChatEffort(
  model: AgentPickerModel | undefined,
  effort: string | undefined,
  props: { disabled?: boolean; effortDefault?: boolean },
  t: Translate
): SessionOptionDescriptor[] {
  const levels = model && structuredModelEfforts(model)
  if (!model || !levels?.length) {
    return []
  }
  const canReset = props.effortDefault !== false
  const picked = levels.find((level) => level.value === effort)
  return [
    {
      id: 'effort',
      label: t('components.native-chat.composer.effort', 'Effort'),
      category: 'thought_level',
      transport: 'agent-session',
      settable: !props.disabled,
      valueSource: picked ? 'applied' : 'default',
      kind: {
        type: 'select',
        choices: canReset
          ? [
              {
                value: TEXT_ACTION_DEFAULT_MODEL,
                label: t('agentPicker.effortDefault', 'Default')
              },
              ...levels
            ]
          : levels,
        currentValue: picked?.value ?? (canReset ? TEXT_ACTION_DEFAULT_MODEL : model.defaultEffort)
      }
    }
  ]
}
