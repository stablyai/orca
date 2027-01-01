import { useMemo } from 'react'
import { STEP_CODE_SEARCH_ALIASES } from '#shared/agent-launch/catalog/tui-agent-display-names'
import { matchBotSearchText } from '#shared/bots/sidebar/bot-sidebar-search'
import { searchAgentPickerModels } from '#shared/agent-launch/picker/agent-launch-picker-search'
import { mobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import { MobileBotAvatar } from '../../bots/avatars/MobileBotAvatar'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { NewWorktreeAgentOption } from '../creation/runtime/new-worktree-agent-selection'
import type { LauncherSheetItem, LauncherSheetRow } from './LauncherSearchSheet'
import type { LauncherBot } from './use-launcher-bots'
import type { LauncherModels } from './use-launcher-models'

/** The agent sheet's rows for bots, agents and models, and the one search over all of them. */
export function useLauncherPickerRows(args: {
  models: LauncherModels
  bots: readonly LauncherBot[]
  agents: readonly NewWorktreeAgentOption[]
  selectedAgentId: string
  pickedBotKey: string | null
  /** Wraps a pick, which returns the sheet to its first page. */
  after: (act: () => void) => () => void
  onPickAgent: (agent: NewWorktreeAgentOption, model?: string, effort?: string) => void
  onPickBot: (botKey: string) => void
}) {
  const t = useMobileTranslation()
  const { models, bots, agents, selectedAgentId, pickedBotKey, after } = args
  const searched = useMemo(
    () => models.lists.flatMap(({ entry, models: listed }) => (listed.length > 0 ? [entry] : [])),
    [models.lists]
  )
  const agentById = useMemo(
    () => new Map<string, NewWorktreeAgentOption>(agents.map((agent) => [agent.id, agent])),
    [agents]
  )
  const blank = agents.find((agent) => agent.id === '__blank__')

  const botDetail = (bot: LauncherBot) =>
    [bot.bot.paused ? t('bots.row.paused', 'Paused') : '', bot.computer].filter(Boolean).join(' · ')
  const botRow = (bot: LauncherBot): LauncherSheetRow => ({
    kind: 'row',
    key: `bot:${bot.key}`,
    title: bot.name,
    value: botDetail(bot) || t('newWorkspace.launcher.bot', 'Bot'),
    icon: (
      <MobileBotAvatar avatar={mobileBotAvatarSource(bot.bot, bot.hostKey)} size={22} circular />
    ),
    selected: pickedBotKey === bot.key,
    onPress: after(() => args.onPickBot(bot.key))
  })
  const agentRow = (agent: NewWorktreeAgentOption, title?: string): LauncherSheetRow => ({
    kind: 'row',
    key: `agent:${agent.id}`,
    title: title ?? agent.label,
    icon: <MobileAgentIcon agentId={agent.id} size={20} />,
    selected: !pickedBotKey && selectedAgentId === agent.id && !models.model,
    onPress: after(() => args.onPickAgent(agent))
  })
  const modelRow = (
    agent: NewWorktreeAgentOption,
    id: string,
    label: string,
    effort?: string
  ): LauncherSheetRow => ({
    kind: 'row',
    key: `model:${agent.id}:${id}:${effort ?? ''}`,
    title: label,
    wrapTitle: true,
    icon: <MobileAgentIcon agentId={agent.id} size={20} />,
    selected:
      !pickedBotKey &&
      selectedAgentId === agent.id &&
      models.model?.value === id &&
      (!effort || models.effort?.value === effort),
    onPress: after(() => args.onPickAgent(agent, id, effort))
  })

  const modelMatches = (entries: typeof searched, query: string): LauncherSheetRow[] =>
    searchAgentPickerModels(entries, query).flatMap(({ entry, model, choices }) => {
      // A hidden alias is not offered, so picking it would start the default model.
      const agent = model.hidden ? undefined : agentById.get(entry.agent)
      const effort = choices.options?.effort
      if (effort && entry.agent === 'antigravity' && !models.antigravityEffort) {
        return []
      }
      const effortLabel = model.efforts.find(({ value }) => value === effort)?.label
      return agent
        ? [
            {
              ...modelRow(
                agent,
                model.id,
                [model.label, effortLabel].filter(Boolean).join(' · '),
                typeof effort === 'string' ? effort : undefined
              ),
              value: agent.label
            }
          ]
        : []
    })

  const searchAll = (query: string): LauncherSheetItem[] => {
    if (!query) {
      return browseAll()
    }
    const words = query.toLowerCase().split(/\s+/)
    const named = ({ id, label }: NewWorktreeAgentOption) => {
      const parts = label.toLowerCase().split(/[\s-]+/)
      if (id === 'step.code') {
        parts.push(...STEP_CODE_SEARCH_ALIASES)
      }
      return words.every((word) => parts.some((part) => part.startsWith(word)))
    }
    return [
      ...bots
        .filter(
          (bot) =>
            matchBotSearchText(bot.name, query) || matchBotSearchText(bot.computer ?? '', query)
        )
        .map(botRow),
      ...agents.filter(named).map((agent) => agentRow(agent)),
      ...modelMatches(searched, query)
    ]
  }

  const browseAll = (): LauncherSheetItem[] => [
    ...(bots.length > 0
      ? [
          { kind: 'header' as const, key: 'bots', title: t('newWorkspace.launcher.bots', 'Bots') },
          ...bots.map(botRow)
        ]
      : []),
    ...agents.flatMap((agent): LauncherSheetItem[] => {
      if (agent.id === '__blank__') {
        return []
      }
      const listed = models.lists.find(({ entry }) => entry.agent === agent.id)?.models ?? []
      return [
        { kind: 'header', key: `header:${agent.id}`, title: agent.label },
        agentRow(
          agent,
          listed.length > 0 ? t('newWorkspace.launcher.defaultModel', 'Default model') : undefined
        ),
        // Older ones wait for a search, as in a chat.
        ...listed
          .filter((model) => !model.hidden && !model.isLegacy)
          .map((model) => modelRow(agent, model.id, model.label))
      ]
    }),
    ...(blank
      ? [
          {
            kind: 'header' as const,
            key: 'no-agent',
            title: t('newWorkspace.launcher.noAgent', 'No agent')
          },
          agentRow(blank)
        ]
      : [])
  ]

  return { agentById, botRow, botDetail, agentRow, searchAll }
}
