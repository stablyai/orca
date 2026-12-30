import type { ReactNode } from 'react'
import { Pressable, Text } from 'react-native'
import { Search } from 'lucide-react-native'
import type { SessionOptionDescriptor } from '../../../../src/shared/native-chat/input/native-chat-session-options'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import {
  LIST_LEADING_INSET,
  ListGroup,
  ListRow,
  SectionHeader
} from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { descriptorRowElements } from '../../session/native-chat/input/session-options/MobileNativeChatSessionOptionRows'
import type { useMoreModelsShown } from '../../session/native-chat/input/session-options/use-more-models-shown'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { NewWorktreeAgentOption } from '../creation/runtime/new-worktree-agent-selection'
import type { LauncherSheetRow } from './LauncherSearchSheet'
import { launcherStylesSheet } from './launcher-styles'
import type { LauncherBot } from './use-launcher-bots'

// The rest are in All bots, so the sheet stays short.
const LISTED_BOTS = 3

export const launcherListRow = (row: LauncherSheetRow) => (
  <ListRow
    key={row.key}
    title={row.title}
    wrapTitle={row.wrapTitle}
    value={row.value}
    leading={row.icon}
    selected={row.selected}
    onPress={row.onPress}
  />
)

/** The agent sheet's first page: search, the agent with its model and effort, then bots. */
export function LauncherPickerHome(props: {
  title: string
  searchLabel: string
  notice: string | undefined
  agent: NewWorktreeAgentOption | undefined
  agentId: string
  bots: readonly LauncherBot[]
  pickedBotKey: string | null
  botRow: (bot: LauncherBot) => LauncherSheetRow
  botDetail: (bot: LauncherBot) => string
  onOpenAgent: () => void
  onSearch: () => void
  /** Model and effort, which a bot or a missing agent has none of. */
  children: ReactNode
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(launcherStylesSheet)
  const colors = useMobileColors()
  const { bots, pickedBotKey, botRow, botDetail, searchLabel, notice } = props
  const pickedBot = bots.find((bot) => bot.key === pickedBotKey)
  const firstBots = bots.slice(0, LISTED_BOTS)
  const listedBots =
    pickedBot && !firstBots.includes(pickedBot) ? [pickedBot, ...firstBots] : firstBots
  return (
    <>
      <Pressable
        style={({ pressed }) => [styles.searchButton, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel={searchLabel}
        onPress={props.onSearch}
      >
        <Search size={16} color={colors.textMuted} />
        <Text style={styles.searchButtonText}>{searchLabel}</Text>
      </Pressable>
      <ListGroup>
        <ListRow
          key="agent"
          title={props.title}
          value={notice ?? (pickedBotKey ? undefined : props.agent?.label)}
          valueIcon={
            notice || pickedBotKey ? undefined : (
              <MobileAgentIcon agentId={props.agentId} size={16} />
            )
          }
          navigates
          onPress={props.onOpenAgent}
        />
        {pickedBotKey || notice ? null : props.children}
      </ListGroup>
      {bots.length > 0 ? (
        <>
          <SectionHeader title={t('newWorkspace.launcher.bots', 'Bots')} />
          <ListGroup separatorInset={LIST_LEADING_INSET}>
            {[
              ...listedBots.map((bot) =>
                launcherListRow({ ...botRow(bot), value: botDetail(bot) || undefined })
              ),
              ...(bots.length > listedBots.length
                ? [
                    <ListRow
                      key="all-bots"
                      title={t('home.start.allBots', 'All bots')}
                      value={String(bots.length)}
                      navigates
                      onPress={props.onSearch}
                    />
                  ]
                : [])
            ]}
          </ListGroup>
        </>
      ) : null}
    </>
  )
}

/** The way back once a model or effort is picked. */
export const launcherDefaultRow = (
  option: SessionOptionDescriptor,
  label: string,
  onPress: () => void
) => (
  <ListRow
    key="default"
    title={label}
    selected={option.valueSource === 'unknown'}
    onPress={onPress}
  />
)

/** One option's choices: a short model list, or effort. */
export function LauncherPickerOption(props: {
  option: SessionOptionDescriptor
  defaultLabel: string
  moreChoices: ReturnType<typeof useMoreModelsShown>
  /** Undefined goes back to the agent's own default. */
  onSetOption: (value: string | undefined) => void
  onInvokeAction: () => void
}) {
  const t = useMobileTranslation()
  const { option, onSetOption } = props
  return (
    <ListGroup>
      {[
        ...(option.valueSource === 'default'
          ? []
          : [launcherDefaultRow(option, props.defaultLabel, () => onSetOption(undefined))]),
        ...descriptorRowElements(
          {
            descriptor: option,
            disabled: false,
            onSetOption: (value) => onSetOption(String(value)),
            onInvokeAction: props.onInvokeAction,
            moreChoices: props.moreChoices
          },
          t
        )
      ]}
    </ListGroup>
  )
}
