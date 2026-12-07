import { memo, useMemo } from 'react'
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
import type { HomeBotRow } from './home-bot-rows'
import { MobileBotRowFold } from '../../bots/MobileBotRowFold'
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
  onOpen: (row: HomeBotRow) => void
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const { row, fold } = props
  // Folded, a group carries its members' Needs you, which their rows would show.
  const needsYou = fold && !fold.open ? fold.needsYou : row.needsYou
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
        row.kind === 'bot' ? (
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
      unread={row.unread}
      preview={
        props.nameComputer
          ? [row.hostLabel, limitText ?? row.preview].filter(Boolean).join(' · ')
          : (limitText ?? row.preview)
      }
      asking={limitText === null && row.kind === 'bot' && row.asking}
      age={row.age}
      dimmed={row.offline === true || (row.kind === 'bot' && row.bot.paused)}
      divider={props.divider}
      nested={props.nested}
      onPress={() => props.onOpen(row)}
      titleTrailing={
        <>
          {needsYou > 0 ? <MobileBotNeedsYouCount count={needsYou} /> : null}
          {fold ? (
            <MobileBotRowFold
              open={fold.open}
              label={
                fold.open
                  ? t('bots.groups.hideMembers', 'Hide {{name}}’s bots', { name: row.title })
                  : t('bots.groups.showMembers', 'Show {{name}}’s bots', { name: row.title })
              }
              count={fold.count}
              onToggle={() => toggleHomeBotGroup(row.key)}
            />
          ) : null}
        </>
      }
    />
  )
})

type HomeBotRowsProps = {
  grouped?: boolean
  /** Keys of the rows whose line names their computer. */
  nameComputer?: ReadonlySet<string>
  onOpen: (row: HomeBotRow) => void
}

/** Home's bot rows with each group's members folded under it, kept from redrawing while unchanged. */
export const MobileHomeBotRows = memo(function MobileHomeBotRows(
  /** `flat`: a search lists every match as its own row. */
  props: HomeBotRowsProps & { rows: readonly HomeBotRow[]; flat?: boolean }
) {
  const open = useHomeBotOpenGroup()
  const { rows, flat } = props
  const blocks = useMemo(
    () => (flat ? rows.map((row) => ({ row, members: [] })) : foldHomeBotRows(rows, open)),
    [rows, flat, open]
  )
  return <MobileHomeBotBlocks {...props} blocks={blocks} />
})

/** Rows already folded (`foldHomeBotRows`): each group, then its members while it is open. */
export const MobileHomeBotBlocks = memo(function MobileHomeBotBlocks(
  props: HomeBotRowsProps & { blocks: readonly HomeBotBlock<HomeBotRow>[] }
) {
  return props.blocks
    .flatMap(({ row, fold, members }) => [
      { row, fold, nested: false },
      ...members.map((member) => ({ row: member, fold: undefined, nested: true }))
    ])
    .map(({ row, fold, nested }, index) => (
      <MobileHomeBotRow
        key={row.key}
        row={row}
        divider={index > 0}
        grouped={props.grouped}
        nameComputer={props.nameComputer?.has(row.key)}
        fold={fold}
        nested={nested}
        onOpen={props.onOpen}
      />
    ))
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
