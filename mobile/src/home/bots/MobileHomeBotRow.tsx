import { memo, useMemo } from 'react'
import { Users } from 'lucide-react-native'
import { View } from 'react-native'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import { homeListStylesSheet } from '../home-list-styles'
import { useThemedStyles } from '../../theme/themed-styles'
import { spacing } from '../../theme/mobile-theme'
import type { favoriteBotRows } from '../../bots/mobile-bot-favorite-rows'
import { botHomeWorktreeId } from '../../bots/host-bots-read'
import { mobileBotRowLimitAndPane } from '../../bots/mobile-bot-row-line'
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
import type { HomeBotRow } from './home-bot-rows'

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
  onOpen: (row: HomeBotRow, paneKey?: string) => void
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const { row } = props
  const surface = props.grouped ? colors.sheetGroup : undefined
  // A kept row (no dot) isn't live, and a server's sessions aren't on its paired computer's feed.
  const live =
    row.kind === 'bot' && row.dot !== null && row.executionHost === LOCAL_EXECUTION_HOST_ID
  // Only a live row's stop can end, so only it redraws on the clock.
  const now = useSharedNowSnapshot(60_000, live ? keepNow : noClock)
  const homeId = row.kind === 'bot' ? botHomeWorktreeId(row.bot) : null
  const workspaceIds = useMemo(() => (homeId ? [homeId] : []), [homeId])
  const stop = useMobileBotUsageLimitStop(live ? row.pairedHostId : null, workspaceIds, now)
  const { limitText, previewPaneKey } =
    row.kind === 'bot'
      ? mobileBotRowLimitAndPane(
          stop,
          row.line,
          { dot: row.dot, chatSessionId: row.bot.chatSessionId },
          now,
          t,
          intlLocale,
          { asking: row.asking }
        )
      : { limitText: null, previewPaneKey: undefined }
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
            <MobileBotRowStatus dot={row.dot} surface={surface} />
          </>
        )
      }
      title={row.title}
      favorite={row}
      unread={row.unread}
      preview={
        // A shared agent's row names no computer: it runs on its owner's.
        props.nameComputer && row.kind !== 'shared'
          ? [row.hostLabel, limitText ?? row.preview].filter(Boolean).join(' · ')
          : (limitText ?? row.preview)
      }
      asking={limitText === null && row.kind === 'bot' && row.asking}
      age={row.age}
      dimmed={row.offline === true || (row.kind === 'bot' && row.bot.paused)}
      divider={props.divider}
      onPress={() => props.onOpen(row, previewPaneKey)}
      titleMark={
        row.kind === 'shared' ? (
          <Users size={14} color={colors.textSecondary} accessibilityLabel={row.preview} />
        ) : null
      }
      titleTrailing={row.needsYou > 0 ? <MobileBotNeedsYouCount count={row.needsYou} /> : null}
    />
  )
})

/** Home's bot rows, kept from redrawing while their list is unchanged. */
export const MobileHomeBotRows = memo(function MobileHomeBotRows(props: {
  rows: readonly HomeBotRow[]
  grouped?: boolean
  /** Keys of the rows whose line names their computer. */
  nameComputer?: ReadonlySet<string>
  onOpen: (row: HomeBotRow, paneKey?: string) => void
}) {
  return props.rows.map((row, index) => (
    <MobileHomeBotRow
      key={row.key}
      row={row}
      divider={index > 0}
      grouped={props.grouped}
      nameComputer={props.nameComputer?.has(row.key)}
      onOpen={props.onOpen}
    />
  ))
})

/** More than one computer's rows: stops at the second computer it meets. */
export function spansComputers(rows: readonly HomeBotRow[]): boolean {
  const first = rows[0]?.placeKey
  return rows.some((row) => row.placeKey !== first)
}

export function MobileHomeBotGroups({
  grouped,
  shown,
  onOpen
}: {
  grouped: boolean
  shown: ReturnType<typeof favoriteBotRows<HomeBotRow>>
  onOpen: (row: HomeBotRow, paneKey?: string) => void
}) {
  const styles = useThemedStyles(homeListStylesSheet)
  const t = useMobileTranslation()
  const computers = useMemo(() => homeBotRowsByComputer(shown.rest), [shown.rest])
  const named = useMemo(() => new Set(shown.pinned.map((row) => row.key)), [shown.pinned])
  if (!grouped) {
    return (
      <View style={[styles.group, { marginTop: spacing.sm }]}>
        <MobileHomeBotRows rows={shown.rows} grouped onOpen={onOpen} />
      </View>
    )
  }
  return (
    <>
      {shown.pinned.length > 0 ? (
        <>
          <MobileHomeSectionHeading
            title={t('bots.favorites.title', 'Favorites')}
            count={shown.pinned.length}
            first
          />
          <View style={styles.group}>
            <MobileHomeBotRows rows={shown.pinned} grouped nameComputer={named} onOpen={onOpen} />
          </View>
        </>
      ) : null}
      {computers.map((computer, index) => (
        <View key={computer.placeKey}>
          <MobileHomeSectionHeading
            title={computer.label}
            count={computer.rows.length}
            first={index === 0 && !shown.pinned.length}
          />
          <View style={styles.group}>
            <MobileHomeBotRows rows={computer.rows} grouped onOpen={onOpen} />
          </View>
        </View>
      ))}
    </>
  )
}

/** The rows' computers, in the order their first rows come. */
export function homeBotRowsByComputer(
  rows: readonly HomeBotRow[]
): { placeKey: string; label: string; rows: HomeBotRow[] }[] {
  const byPlace = new Map<string, { placeKey: string; label: string; rows: HomeBotRow[] }>()
  for (const row of rows) {
    const place = byPlace.get(row.placeKey)
    if (place) {
      place.rows.push(row)
    } else {
      byPlace.set(row.placeKey, { placeKey: row.placeKey, label: row.hostLabel, rows: [row] })
    }
  }
  return [...byPlace.values()]
}
