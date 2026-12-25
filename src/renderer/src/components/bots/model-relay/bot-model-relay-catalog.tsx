import { useEffect, useMemo, useState } from 'react'
import { AgentVariantIcon } from '@/components/agent/icons/AgentVariantIcon'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import type { useTranslate } from '@/i18n/use-translate'
import { botHostTarget } from '@/lib/bot-hosts'
import { readModelMenuCatalog } from '@/runtime/native-chat/model-catalogs/model-menu-catalog-read'
import { useBotAgentMenu } from '../settings-view/use-bot-agent-choices'
import { isBotAgent, type Bot, type BotAgent } from '#shared/bot-types'
import { getAgentSessionOptionLaunchCatalog } from '#shared/agent-session/options/agent-session-option-catalog'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { sayNativeChatSessionOptionTranslated as say } from '@/components/native-chat/session/options/controls/native-chat-session-option-labels-text'
import { nativeChatSessionChoiceShortLabel } from '#shared/native-chat/input/session-options/native-chat-session-option-labels'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'

export type RelayEffortChoice = { value: string; label: string; shortLabel?: string }
export type RelayModelEntry = {
  agent: BotAgent
  id: string
  label: string
  efforts: RelayEffortChoice[]
  defaultEffort?: string
}
export type RelaySlotDraft = { agent: BotAgent; model: string; effort?: string }
export type RelayPickerResult =
  | { clear: true }
  | { clear: false; agent: BotAgent; model: string; effort?: string }

export function effortChoices(
  options:
    | readonly {
        id: string
        kind:
          | {
              type: 'select'
              choices: readonly { value: string; label: string; shortLabel?: string }[]
              defaultValue?: string
            }
          | { type: 'boolean'; defaultValue: boolean }
      }[]
    | undefined
): { choices: RelayEffortChoice[]; defaultEffort?: string } {
  const effort = options?.find((option) => option.id === 'effort')
  if (!effort || effort.kind.type !== 'select') {
    return { choices: [] }
  }
  return {
    choices: effort.kind.choices.map((choice) => ({
      value: choice.value,
      label: choice.label,
      ...(choice.shortLabel ? { shortLabel: choice.shortLabel } : {})
    })),
    ...(effort.kind.defaultValue ? { defaultEffort: effort.kind.defaultValue } : {})
  }
}

export function seedEntries(agent: BotAgent): RelayModelEntry[] {
  const catalog = getAgentSessionOptionLaunchCatalog(agent)
  if (!catalog) {
    return []
  }
  return catalog.models.map((model) => {
    const effort = effortChoices(model.options)
    return {
      agent,
      id: model.id,
      label: model.label,
      efforts: effort.choices,
      ...(effort.defaultEffort ? { defaultEffort: effort.defaultEffort } : {})
    }
  })
}

export function liveEntries(
  agent: BotAgent,
  models: readonly {
    id: string
    label: string
    efforts: readonly { value: string; label: string; shortLabel?: string }[]
    defaultEffort?: string
    declaredDefaultEffort?: string | null
  }[]
): RelayModelEntry[] {
  return models.map((model) => ({
    agent,
    id: model.id,
    label: model.label,
    efforts: model.efforts.map((choice) => ({
      value: choice.value,
      label: choice.label,
      ...(choice.shortLabel ? { shortLabel: choice.shortLabel } : {})
    })),
    ...((model.defaultEffort ?? model.declaredDefaultEffort)
      ? { defaultEffort: model.defaultEffort ?? model.declaredDefaultEffort ?? undefined }
      : {})
  }))
}

export function effortLabel(choice: RelayEffortChoice): string {
  return choice.shortLabel ?? nativeChatSessionChoiceShortLabel(choice, say, 'effort')
}

export function defaultEffortFor(entry: RelayModelEntry, keep?: string): string | undefined {
  if (entry.efforts.length === 0) {
    return undefined
  }
  if (keep && entry.efforts.some((choice) => choice.value === keep)) {
    return keep
  }
  if (entry.defaultEffort && entry.efforts.some((choice) => choice.value === entry.defaultEffort)) {
    return entry.defaultEffort
  }
  const medium = entry.efforts.find((choice) => choice.value === 'medium')
  return medium?.value ?? entry.efforts[Math.min(1, entry.efforts.length - 1)]?.value
}

export function AgentGlyph({
  agent,
  className
}: {
  agent: BotAgent
  className?: string
}): React.JSX.Element {
  return isTuiAgent(agent) ? (
    <AgentVariantIcon agent={agent} size={14} className={className} />
  ) : (
    <AgentTypeIcon agentType={agent} size={14} className={className} />
  )
}

export function RelayAgentGlyph({
  agent,
  className
}: {
  agent: BotAgent
  className?: string
}): React.JSX.Element {
  return <AgentGlyph agent={agent} className={className} />
}

export function useRelayModelCatalog(
  bot: Bot,
  open: boolean
): {
  entries: RelayModelEntry[]
  loading: boolean
} {
  const { choices } = useBotAgentMenu(bot.hostId, open, bot.agent)
  const [live, setLive] = useState<Partial<Record<BotAgent, RelayModelEntry[]>>>({})
  const [loading, setLoading] = useState(false)
  const target = botHostTarget(bot.hostId)
  const worktree = `id:${folderWorkspaceKey(bot.folderWorkspaceId)}`
  const choicesKey = choices.join(',')
  useEffect(() => {
    if (!open) {
      return
    }
    const controller = new AbortController()
    let active = true
    const agents = choicesKey
      .split(',')
      .filter((entry): entry is BotAgent => entry.length > 0 && isBotAgent(entry))
    setLoading(agents.length > 0)
    void Promise.all(
      agents.map(async (agent) => {
        const result = await readModelMenuCatalog(
          { target, agent, worktree },
          true,
          controller.signal
        ).catch(() => undefined)
        return [agent, result] as const
      })
    ).then((answers) => {
      if (!active) {
        return
      }
      const next: Partial<Record<BotAgent, RelayModelEntry[]>> = {}
      for (const [agent, result] of answers) {
        if (result && result.origin !== 'unknown' && result.models.length > 0) {
          next[agent] = liveEntries(agent, result.models)
        }
      }
      setLive(next)
      setLoading(false)
    })
    return () => {
      active = false
      controller.abort()
    }
  }, [open, bot.hostId, worktree, choicesKey, target])

  const entries = useMemo(() => {
    const agents = choices.length > 0 ? choices : [bot.agent]
    const list: RelayModelEntry[] = []
    const seen = new Set<string>()
    for (const agent of agents) {
      const rows = live[agent] && live[agent]!.length > 0 ? live[agent]! : seedEntries(agent)
      for (const row of rows) {
        const key = `${agent}:${row.id}`
        if (seen.has(key)) {
          continue
        }
        seen.add(key)
        list.push(row)
      }
    }
    return list
  }, [bot.agent, choices, live])

  return { entries, loading }
}

export function entryKey(entry: Pick<RelayModelEntry, 'agent' | 'id'>): string {
  return `${entry.agent}:${entry.id}`
}

export function rowsLoadingText(t: ReturnType<typeof useTranslate>, loading: boolean): string {
  return loading
    ? t('bots.modelRelay.loadingModels', 'Loading models…')
    : t('bots.modelRelay.noModelsMatch', 'No models match. Try another search.')
}
