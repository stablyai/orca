import { memo, useMemo } from 'react'
import { View } from 'react-native'
import { Users } from 'lucide-react-native'
import { botHomeWorktreeId } from '../../bots/host-bots-read'
import { mobileBotRowLimitText } from '../../bots/mobile-bot-row-line'
import { useMobileBotUsageLimitStop } from '../../bots/use-mobile-bot-usage-limit-stop'
import { useSharedNowSnapshot } from '../../hooks/use-now'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { mobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import { MobileBotFaceStack } from '../../bots/MobileBotFaceStack'
import { MobileBotRowView } from '../../bots/MobileBotHomeRow'
import {
  MobileBotNeedsYouCount,
  MobileBotRowAvatar,
  MobileBotRowStatus
} from '../../bots/MobileBotRowBadges'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { spacing } from '../../theme/mobile-theme'
import { useThemedStyles } from '../../theme/themed-styles'
import { homeListStylesSheet } from '../home-list-styles'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import type { HomeBotRow } from './home-bot-rows'
import { MobileBotRowFold } from '../../bots/MobileBotRowFold'
import { MobileBotGroupChildRow } from '../../bots/MobileBotChatRows'
import { botGroupFoldChildKey } from '../../bots/bot-group-fold-rows'
import type { BotGroupRouteTarget } from '../../bots/bot-group-room-host'
import { useClosedBotGroupThreads } from '../../bots/use-closed-bot-group-threads'
import {
  foldHomeBotRows,
  toggleHomeBotGroup,
  useHomeBotOpenGroup,
  type HomeBotBlock
} from './home-bot-group-fold'

const keepNow = (now: number): number => now
const noClock = (): number => 0

/** A bot or room on Home: the computer's Bots row. */
export const MobileHomeBotRow = memo(function MobileHomeBotRow(props: {
  row: HomeBotRow
  divider: boolean
  /** It sits on Feed's grouped panel, which its status ring matches. */
  grouped?: boolean
  /** Another row in its list has the same name on another computer, so its line names its own. */
  nameComputer?: boolean
  /** A group whose members list under it: its fold. */
  fold?: HomeBotBlock<HomeBotRow>['fold']
  /** A member under its open group, one step in. */
  nested?: boolean
  groupOffline?: boolean
  onOpen: (row: HomeBotRow) => void
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const { row, fold } = props
  const closedFold = fold?.open === false ? fold : undefined
  const needsYou = closedFold?.needsYou ?? row.needsYou
  const surface = props.grouped ? colors.sheetGroup : undefined
  // A kept row (no dot) isn't live, and a server's sessions aren't on its paired computer's feed.
  const live =
    row.kind === 'bot' && row.dot !== null && row.executionHost === LOCAL_EXECUTION_HOST_ID
  // Only a live row's stop can end, so only it redraws on the clock.
  const now = useSharedNowSnapshot(60_000, live ? keepNow : noClock)
  const homeId = row.kind === 'bot' ? botHomeWorktreeId(row.bot) : null
  const workspaceIds = useMemo(() => (homeId ? [homeId] : []), [homeId])
  const stop = useMobileBotUsageLimitStop(live ? row.pairedHostId : null, workspaceIds, now)
  const limitText =
    row.kind === 'bot'
      ? mobileBotRowLimitText(
          stop,
          row.line,
          { dot: row.dot, chatSessionId: row.bot.chatSessionId },
          now,
          t,
          intlLocale
        )
      : null
  return (
    <MobileBotRowView
      avatar={
        row.kind === 'shared' ? (
          <MobileBotRowAvatar avatar={row.avatar} dot={row.dot} surface={surface} />
        ) : row.kind === 'bot' ? (
          <MobileBotRowAvatar
            avatar={mobileBotAvatarSource(row.bot)}
            dot={row.dot}
            stopped={limitText !== null}
            surface={surface}
          />
        ) : (
          <>
            <MobileBotFaceStack faces={row.faces} ringColor={surface} />
            <MobileBotRowStatus
              dot={row.dot === 'permission' ? row.dot : (closedFold?.dot ?? row.dot)}
              surface={surface}
            />
          </>
        )
      }
      title={row.title}
      unread={row.unread || closedFold?.unread === true}
      preview={
        // A shared agent's row names no computer: it runs on its owner's.
        props.nameComputer && row.kind !== 'shared'
          ? [row.hostLabel, limitText ?? row.preview].filter(Boolean).join(' · ')
          : (limitText ?? row.preview)
      }
      asking={limitText === null && row.kind === 'bot' && row.asking}
      age={row.age}
      dimmed={props.groupOffline || row.offline === true || (row.kind === 'bot' && row.bot.paused)}
      divider={props.divider}
      nested={props.nested}
      onPress={() => props.onOpen(row)}
      titleMark={
        row.kind === 'shared' ? (
          <Users size={14} color={colors.textSecondary} accessibilityLabel={row.preview} />
        ) : null
      }
      titleTrailing={needsYou > 0 ? <MobileBotNeedsYouCount count={needsYou} /> : null}
      action={
        fold ? (
          <MobileBotRowFold
            open={fold.open}
            label={
              fold.open
                ? t('bots.groups.hideContents', 'Hide {{name}}’s contents', { name: row.title })
                : t('bots.groups.showContents', 'Show {{name}}’s contents', { name: row.title })
            }
            count={fold.count}
            onToggle={() => toggleHomeBotGroup(row.key)}
          />
        ) : null
      }
    />
  )
})

type HomeBotRowsProps = {
  grouped?: boolean
  /** Keys of the rows whose line names their computer. */
  nameComputer?: ReadonlySet<string>
  onOpen: HomeBotOpen
}

export type HomeBotOpen = (row: HomeBotRow, target?: BotGroupRouteTarget) => void

export function useHomeBotBlocks(
  rows: readonly HomeBotRow[],
  flat = false
): HomeBotBlock<HomeBotRow>[] {
  const open = useHomeBotOpenGroup()
  const group = !flat ? rows.find((row) => row.kind === 'group' && row.key === open) : undefined
  const { closedThreads } = useClosedBotGroupThreads(
    group?.pairedHostId,
    group?.kind === 'group' ? group.group.id : undefined,
    group?.executionHost
  )
  return useMemo(
    () =>
      flat ? rows.map((row) => ({ row, members: [] })) : foldHomeBotRows(rows, open, closedThreads),
    [rows, flat, open, closedThreads]
  )
}

/** Rows already folded (`foldHomeBotRows`): each group, then its members while it is open. */
export const MobileHomeBotBlocks = memo(function MobileHomeBotBlocks(
  props: HomeBotRowsProps & { blocks: readonly HomeBotBlock<HomeBotRow>[] }
) {
  return props.blocks.flatMap(({ row, fold, children, members }, index) => [
    <MobileHomeBotRow
      key={row.key}
      row={row}
      divider={index > 0}
      grouped={props.grouped}
      nameComputer={props.nameComputer?.has(row.key)}
      fold={fold}
      onOpen={props.onOpen}
    />,
    ...(children ?? []).map((child) => (
      <MobileBotGroupChildRow
        key={botGroupFoldChildKey(row.key, child)}
        child={child}
        dimmed={row.offline}
        onPress={() => props.onOpen(row, child.kind === 'thread' ? child.id : { items: true })}
      />
    )),
    ...members.map((member) => (
      <MobileHomeBotRow
        key={JSON.stringify(['group-member', row.key, member.key])}
        row={member}
        divider={false}
        grouped={props.grouped}
        nameComputer={member.placeKey !== row.placeKey || props.nameComputer?.has(member.key)}
        groupOffline={row.offline}
        nested
        onOpen={props.onOpen}
      />
    ))
  ])
})

const ungroupedMargin = { marginTop: spacing.sm }

export function MobileHomeBotList({
  rows,
  allRows,
  flat,
  onOpen
}: {
  rows: readonly HomeBotRow[]
  allRows: readonly HomeBotRow[]
  flat: boolean
  onOpen: HomeBotOpen
}) {
  const list = useThemedStyles(homeListStylesSheet)
  const blocks = useHomeBotBlocks(rows, flat)
  const computers = useMemo(() => homeBotBlocksByComputer(blocks), [blocks])
  // Grouping follows the full list so searching never swaps the rows' wrappers.
  const grouped = useMemo(
    () => allRows.some((row) => row.placeKey !== allRows[0]?.placeKey),
    [allRows]
  )
  return grouped ? (
    computers.map((computer, index) => (
      <View key={computer.placeKey}>
        <MobileHomeSectionHeading
          title={computer.label}
          count={computer.blocks.length}
          first={index === 0}
        />
        <View style={list.group}>
          <MobileHomeBotBlocks blocks={computer.blocks} grouped onOpen={onOpen} />
        </View>
      </View>
    ))
  ) : blocks.length > 0 ? (
    <View style={[list.group, ungroupedMargin]}>
      <MobileHomeBotBlocks blocks={blocks} grouped onOpen={onOpen} />
    </View>
  ) : null
}

/** The rows' computers, in the order their first rows come. */
function homeBotBlocksByComputer(
  blocks: readonly HomeBotBlock<HomeBotRow>[]
): { placeKey: string; label: string; blocks: HomeBotBlock<HomeBotRow>[] }[] {
  const byPlace = new Map<
    string,
    { placeKey: string; label: string; blocks: HomeBotBlock<HomeBotRow>[] }
  >()
  for (const block of blocks) {
    const { row } = block
    const place = byPlace.get(row.placeKey)
    if (place) {
      place.blocks.push(block)
    } else {
      byPlace.set(row.placeKey, { placeKey: row.placeKey, label: row.hostLabel, blocks: [block] })
    }
  }
  return [...byPlace.values()]
}
