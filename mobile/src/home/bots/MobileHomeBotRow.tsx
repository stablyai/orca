import { memo, useMemo } from 'react'
import type { AccessibilityActionEvent, AccessibilityActionInfo } from 'react-native'
import { Pin, PinOff, Users } from 'lucide-react-native'
import { botHomeWorktreeId } from '../../bots/host-bots-read'
import { mobileBotRowLimitAndPane } from '../../bots/mobile-bot-row-line'
import { useMobileBotUsageLimitStop } from '../../bots/use-mobile-bot-usage-limit-stop'
import { SwipeRowActions } from '../../components/list/SwipeRowActions'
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
import { triggerSelection } from '../../platform/haptics/haptics'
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
  pinned?: boolean
  /** Shows a quiet pin glyph beside the title when pinned rows share a group with unpinned ones. */
  showPinMark?: boolean
  onOpen: (row: HomeBotRow, paneKey?: string) => void
  onLongPress?: (row: HomeBotRow) => void
  onTogglePin?: (row: HomeBotRow, pinned: boolean) => void
  moveBy?: (delta: -1 | 1) => void
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const { row, pinned = false, onTogglePin, moveBy } = props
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
  const pinLabel = pinned
    ? t('hostScreen.hostScreenOverlays.unpin', 'Unpin')
    : t('hostScreen.hostScreenOverlays.pin', 'Pin')
  const accessibilityActions = useMemo<AccessibilityActionInfo[] | undefined>(() => {
    const actions: AccessibilityActionInfo[] = []
    if (onTogglePin) {
      actions.push({ name: 'togglePin', label: pinLabel })
    }
    if (moveBy) {
      actions.push(
        { name: 'moveUp', label: t('components.dragReorderRow.moveUp', 'Move up') },
        { name: 'moveDown', label: t('components.dragReorderRow.moveDown', 'Move down') }
      )
    }
    return actions.length > 0 ? actions : undefined
  }, [moveBy, onTogglePin, pinLabel, t])
  const handleAccessibilityAction = (event: AccessibilityActionEvent) => {
    if (event.nativeEvent.actionName === 'togglePin' && onTogglePin) {
      triggerSelection()
      onTogglePin(row, !pinned)
    } else if (event.nativeEvent.actionName === 'moveUp' && moveBy) {
      moveBy(-1)
    } else if (event.nativeEvent.actionName === 'moveDown' && moveBy) {
      moveBy(1)
    }
  }
  const trailingSwipe = onTogglePin
    ? {
        label: pinLabel,
        accessibilityLabel: pinLabel,
        icon: pinned ? PinOff : Pin,
        background: colors.textMuted,
        foreground: colors.onAccent,
        onPress: () => {
          triggerSelection()
          onTogglePin(row, !pinned)
        }
      }
    : undefined
  return (
    <SwipeRowActions trailing={trailingSwipe} surface={surface}>
      {(guardPress) => (
        <MobileBotRowView
          avatar={
            row.kind === 'shared' ? (
              <MobileBotRowAvatar avatar={row.avatar} dot={row.dot} surface={surface} />
            ) : row.kind === 'bot' ? (
              <MobileBotRowAvatar
                avatar={mobileBotAvatarSource(row.bot, row.computerKey)}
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
          onPress={guardPress(() => props.onOpen(row, previewPaneKey))}
          onLongPress={props.onLongPress ? () => props.onLongPress?.(row) : undefined}
          accessibilityActions={accessibilityActions}
          onAccessibilityAction={accessibilityActions ? handleAccessibilityAction : undefined}
          titleMark={
            row.kind === 'shared' ? (
              <Users size={14} color={colors.textSecondary} accessibilityLabel={row.preview} />
            ) : null
          }
          titleTrailing={
            props.showPinMark || row.needsYou > 0 ? (
              <>
                {props.showPinMark ? <Pin size={12} color={colors.textMuted} /> : null}
                {row.needsYou > 0 ? <MobileBotNeedsYouCount count={row.needsYou} /> : null}
              </>
            ) : null
          }
        />
      )}
    </SwipeRowActions>
  )
})

/** Home's bot rows, kept from redrawing while their list is unchanged. */
export const MobileHomeBotRows = memo(function MobileHomeBotRows(props: {
  rows: readonly HomeBotRow[]
  grouped?: boolean
  /** Keys of the rows whose line names their computer. */
  nameComputer?: ReadonlySet<string>
  pinnedKeys?: ReadonlySet<string>
  showPinMark?: boolean
  onOpen: (row: HomeBotRow, paneKey?: string) => void
  onLongPress?: (row: HomeBotRow) => void
  onTogglePin?: (row: HomeBotRow, pinned: boolean) => void
}) {
  return props.rows.map((row, index) => {
    const pinned = props.pinnedKeys?.has(row.key) === true
    return (
      <MobileHomeBotRow
        key={row.key}
        row={row}
        divider={index > 0}
        grouped={props.grouped}
        nameComputer={props.nameComputer?.has(row.key)}
        pinned={pinned}
        showPinMark={props.showPinMark === true && pinned}
        onOpen={props.onOpen}
        onLongPress={props.onLongPress}
        onTogglePin={props.onTogglePin}
      />
    )
  })
})

/** More than one computer's rows: stops at the second computer it meets. */
export function spansComputers(rows: readonly HomeBotRow[]): boolean {
  const first = rows[0]?.placeKey
  return rows.some((row) => row.placeKey !== first)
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
