import { useMemo, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { Search } from 'lucide-react-native'
import type { SessionOptionDescriptor } from '../../../../src/shared/native-chat/input/native-chat-session-options'
import { searchAgentPickerModels } from '../../../../src/shared/agent-launch/picker/agent-launch-picker-search'
import { mobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import { MobileBotAvatar } from '../../bots/avatars/MobileBotAvatar'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import {
  LIST_LEADING_INSET,
  ListGroup,
  ListRow,
  SectionHeader
} from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useBackClaim } from '../../navigation/use-back-claim'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import {
  MobileNativeChatModelSearchList,
  modelListNeedsSearch
} from '../../session/native-chat/input/session-options/MobileNativeChatModelSearchList'
import {
  descriptorRowElements,
  SessionOptionSummaryRow
} from '../../session/native-chat/input/session-options/MobileNativeChatSessionOptionRows'
import { mobileSessionOptionSummaryValue } from '../../session/native-chat/input/session-options/mobile-native-chat-session-option-labels'
import { useMoreModelsShown } from '../../session/native-chat/input/session-options/use-more-models-shown'
import { useThemedStyles } from '../../theme/themed-styles'
import type { NewWorktreeAgentOption } from '../creation/runtime/new-worktree-agent-selection'
import {
  LauncherSearchSheet,
  type LauncherSheetItem,
  type LauncherSheetRow
} from './LauncherSearchSheet'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { launcherStylesSheet } from './launcher-styles'
import { RisenSheetRows } from '../../components/bottom-drawer/second-tap-guard'
import type { LauncherBot } from './use-launcher-bots'
import type { LauncherModels } from './use-launcher-models'

// The rest are in All bots, so the agent's rows stay in view.
const LISTED_BOTS = 3

type Page = 'home' | 'agent' | 'model' | 'effort'

/** Who does it: the chat's options sheet with bots among the agents, and one search over all of them. */
export function LauncherModelPicker(props: {
  visible: boolean
  agents: readonly NewWorktreeAgentOption[]
  selectedAgentId: string
  notice?: string
  onRetry?: () => void
  models: LauncherModels
  bots: readonly LauncherBot[]
  botHostKey: string | undefined
  pickedBotId: string | null
  onPickAgent: (agent: NewWorktreeAgentOption, model?: string, effort?: string) => void
  onPickBot: (botId: string) => void
  onClose: () => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(launcherStylesSheet)
  const colors = useMobileColors()
  const { models, bots, agents, selectedAgentId, pickedBotId, visible, onClose } = props
  const [page, setPage] = useState<Page>('home')
  const [searching, setSearching] = useState(false)
  const [wasVisible, setWasVisible] = useState(visible)
  if (visible !== wasVisible) {
    setWasVisible(visible)
    setSearching(false)
    if (visible) {
      setPage('home')
    }
  }
  const searched = useMemo(
    () => models.lists.flatMap(({ entry, models: listed }) => (listed.length > 0 ? [entry] : [])),
    [models.lists]
  )
  const agentById = useMemo(
    () => new Map<string, NewWorktreeAgentOption>(agents.map((agent) => [agent.id, agent])),
    [agents]
  )
  const blank = agents.find((agent) => agent.id === '__blank__')

  const goHome = () => setPage('home')
  useBackClaim(
    visible && !searching && page !== 'home'
      ? () => {
          goHome()
          return true
        }
      : null
  )
  const homeAfter = (act: () => void) => () => {
    act()
    setSearching(false)
    goHome()
  }
  const botRow = (bot: LauncherBot): LauncherSheetRow => ({
    kind: 'row',
    key: `bot:${bot.id}`,
    title: bot.name,
    value: t('newWorkspace.launcher.bot', 'Bot'),
    icon: <BotFace bot={bot} hostKey={props.botHostKey} size={22} />,
    selected: pickedBotId === bot.id,
    onPress: homeAfter(() => props.onPickBot(bot.id))
  })
  const agentRow = (agent: NewWorktreeAgentOption, title?: string): LauncherSheetRow => ({
    kind: 'row',
    key: `agent:${agent.id}`,
    title: title ?? agent.label,
    icon: <MobileAgentIcon agentId={agent.id} size={20} />,
    selected: !pickedBotId && selectedAgentId === agent.id && !models.model,
    onPress: homeAfter(() => props.onPickAgent(agent))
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
    icon: <MobileAgentIcon agentId={agent.id} size={20} />,
    selected:
      !pickedBotId &&
      selectedAgentId === agent.id &&
      models.model?.value === id &&
      (!effort || models.effort?.value === effort),
    onPress: homeAfter(() => props.onPickAgent(agent, id, effort))
  })

  const modelMatches = (entries: typeof searched, query: string): LauncherSheetRow[] =>
    searchAgentPickerModels(entries, query).flatMap(({ entry, model, choices }) => {
      // A hidden alias is not offered, so picking it would start the default model.
      const agent = model.hidden ? undefined : agentById.get(entry.agent)
      const effort = choices.options?.effort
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
    const named = (name: string) => {
      const parts = name.toLowerCase().split(/[\s-]+/)
      return words.every((word) => parts.some((part) => part.startsWith(word)))
    }
    return [
      ...bots.filter((bot) => named(bot.name)).map(botRow),
      ...agents.filter((agent) => named(agent.label)).map((agent) => agentRow(agent)),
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
    ...models.lists.flatMap(({ entry, models: listed }): LauncherSheetItem[] => {
      const agent = agentById.get(entry.agent)
      return agent
        ? [
            { kind: 'header', key: `header:${entry.agent}`, title: entry.label },
            agentRow(
              agent,
              listed.length > 0
                ? t('newWorkspace.launcher.defaultModel', 'Default model')
                : undefined
            ),
            // Older ones wait for a search, as in a chat.
            ...listed
              .filter((model) => !model.hidden && !model.isLegacy)
              .map((model) => modelRow(agent, model.id, model.label))
          ]
        : []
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

  const pickedBot = bots.find((bot) => bot.id === pickedBotId)
  const firstBots = bots.slice(0, LISTED_BOTS)
  const listedBots =
    pickedBot && !firstBots.includes(pickedBot) ? [pickedBot, ...firstBots] : firstBots
  const selectedAgent = agentById.get(selectedAgentId)
  const model = models.options.find(({ id }) => id === 'model')
  const effort = models.options.find(({ id }) => id === 'effort')
  const open = page === 'model' ? model : page === 'effort' ? effort : undefined
  const moreModels = useMoreModelsShown(model)
  const searchesModels = page === 'model' && modelListNeedsSearch(model)
  const defaultLabel = t('chat.sessionOptionRows.defaultMarker', 'Default')
  const setOption = (option: SessionOptionDescriptor, value: string | undefined) =>
    homeAfter(() => {
      if (option !== model) {
        models.pickEffort(value)
      } else if (selectedAgent) {
        props.onPickAgent(selectedAgent, value)
      }
    })()
  const summaryRow = (option: SessionOptionDescriptor, to: Page) => (
    <SessionOptionSummaryRow
      key={option.id}
      label={titles[to]}
      // Unknown here is not unset: the agent starts on a default this computer hasn't named.
      value={
        option.valueSource === 'unknown' ? defaultLabel : mobileSessionOptionSummaryValue(option, t)
      }
      disabled={false}
      onPress={() => setPage(to)}
    />
  )
  const titles: Record<Page, string> = {
    home: t('chat.sessionOptionPickers.title', 'Chat options'),
    agent: t('chat.sessionOptionPickers.agent', 'Agent'),
    model: t('chat.sessionOptionCopy.model', 'Model'),
    effort: t('chat.sessionOptionCopy.effort', 'Effort')
  }
  const searchLabel =
    bots.length > 0
      ? t('newWorkspace.launcher.searchModelsAndBots', 'Search models and bots')
      : t('newWorkspace.launcher.searchModels', 'Search models')
  const listRow = (row: LauncherSheetRow) => (
    <ListRow
      key={row.key}
      title={row.title}
      leading={row.icon}
      selected={row.selected}
      onPress={row.onPress}
    />
  )

  return (
    <>
      <BottomDrawer
        visible={visible}
        interactive={!searching}
        onClose={onClose}
        scrollResetKey={page}
        fillAvailable={searchesModels}
        contentScrollable={!searchesModels}
        zIndex={1060}
      >
        <SheetHeader
          title={titles[page]}
          {...(page === 'home'
            ? {}
            : { onBack: { label: t('common.back', 'Back'), onPress: goHome } })}
          trailing={{ label: t('common.done', 'Done'), onPress: onClose }}
        />
        <View style={styles.pageTop} />
        <RisenSheetRows style={searchesModels && styles.results}>
          {page === 'home' ? (
            <>
              <Pressable
                style={({ pressed }) => [styles.searchButton, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel={searchLabel}
                onPress={() => setSearching(true)}
              >
                <Search size={16} color={colors.textMuted} />
                <Text style={styles.searchButtonText}>{searchLabel}</Text>
              </Pressable>
              {bots.length > 0 ? (
                <>
                  <SectionHeader title={t('newWorkspace.launcher.bots', 'Bots')} first />
                  <ListGroup separatorInset={LIST_LEADING_INSET}>
                    {[
                      ...listedBots.map((bot) => listRow({ ...botRow(bot), value: undefined })),
                      ...(bots.length > listedBots.length
                        ? [
                            <ListRow
                              key="all-bots"
                              title={t('home.start.allBots', 'All bots')}
                              value={String(bots.length)}
                              navigates
                              onPress={() => setSearching(true)}
                            />
                          ]
                        : [])
                    ]}
                  </ListGroup>
                  <SectionHeader title={t('home.tabs.agents', 'Agents')} />
                </>
              ) : null}
              <ListGroup>
                <ListRow
                  key="agent"
                  title={titles.agent}
                  value={props.notice ?? selectedAgent?.label}
                  valueIcon={
                    props.notice ? undefined : (
                      <MobileAgentIcon agentId={selectedAgentId} size={16} />
                    )
                  }
                  navigates
                  onPress={() => setPage('agent')}
                />
                {!pickedBot && !props.notice && model ? summaryRow(model, 'model') : null}
                {!pickedBot && !props.notice && effort ? summaryRow(effort, 'effort') : null}
              </ListGroup>
            </>
          ) : page === 'agent' ? (
            <ListGroup separatorInset={LIST_LEADING_INSET}>
              {props.notice ? (
                <ListRow
                  key="notice"
                  title={props.notice}
                  value={props.onRetry ? t('common.retry', 'Retry') : undefined}
                  onPress={props.onRetry}
                />
              ) : null}
              {agents.map((agent) =>
                listRow({
                  ...agentRow(agent),
                  selected: !pickedBotId && selectedAgentId === agent.id,
                  // Picking the one already picked keeps its model.
                  ...(!pickedBotId && selectedAgentId === agent.id ? { onPress: goHome } : {})
                })
              )}
            </ListGroup>
          ) : !open ? null : searchesModels ? (
            <MobileNativeChatModelSearchList
              model={open}
              disabled={false}
              moreChoices={moreModels}
              onSetOption={(value) => setOption(open, String(value))}
            />
          ) : (
            <ListGroup>
              {[
                // Once something is picked, this is the way back.
                ...(open.valueSource === 'default'
                  ? []
                  : [
                      <ListRow
                        key="default"
                        title={defaultLabel}
                        selected={open.valueSource === 'unknown'}
                        onPress={() => setOption(open, undefined)}
                      />
                    ]),
                ...descriptorRowElements(
                  {
                    descriptor: open,
                    disabled: false,
                    onSetOption: (value) => setOption(open, String(value)),
                    onInvokeAction: goHome,
                    moreChoices: moreModels
                  },
                  t
                )
              ]}
            </ListGroup>
          )}
        </RisenSheetRows>
      </BottomDrawer>
      <LauncherSearchSheet
        visible={visible && searching}
        placeholder={searchLabel}
        onClose={() => setSearching(false)}
      >
        {searchAll}
      </LauncherSearchSheet>
    </>
  )
}

function BotFace({
  bot,
  hostKey,
  size
}: {
  bot: LauncherBot
  hostKey: string | undefined
  size: number
}) {
  return <MobileBotAvatar avatar={mobileBotAvatarSource(bot, hostKey)} size={size} circular />
}
