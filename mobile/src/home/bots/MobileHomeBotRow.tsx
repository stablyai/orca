import { memo, useMemo } from 'react'
import { Users } from 'lucide-react-native'
import { botHomeWorktreeId } from '../../bots/host-bots-read'
import { mobileBotRowLimitAndPane } from '../../bots/mobile-bot-row-line'
import { useMobileBotUsageLimitStop } from '../../bots/use-mobile-bot-usage-limit-stop'
import { useSharedNowSnapshot } from '../../hooks/use-now'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { MobileBotRowView } from '../../bots/MobileBotRowView'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { areStructurallyEqual } from '../../worktree/catalog/structural-equality'
import { triggerMediumImpact } from '../../platform/haptics/haptics'
import type { HomeBotRow } from './home-bot-rows'
import { homeBotRowSettings } from './home-bot-row-settings'
import { botFaceState, MobileHomeBotFace } from './MobileHomeBotFace'

const NO_ASKS: ReadonlySet<string> = new Set()

const keepNow = (now: number): number => now
const noClock = (): number => 0

/** A live bot's usage-limit stop, which takes its line's place, and the pane its line opens. */
export function useHomeBotRowLimit(row: HomeBotRow): {
  limitText: string | null
  previewPaneKey: string | undefined
} {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  // A kept row (no dot) isn't live, and a server's sessions aren't on its paired computer's feed.
  const live =
    row.kind === 'bot' && row.dot !== null && row.executionHost === LOCAL_EXECUTION_HOST_ID
  // Only a live row's stop can end, so only it redraws on the clock.
  const now = useSharedNowSnapshot(60_000, live ? keepNow : noClock)
  const homeId = row.kind === 'bot' ? botHomeWorktreeId(row.bot) : null
  const workspaceIds = useMemo(() => (homeId ? [homeId] : []), [homeId])
  const stop = useMobileBotUsageLimitStop(live ? row.pairedHostId : null, workspaceIds, now)
  return row.kind === 'bot'
    ? mobileBotRowLimitAndPane(
        stop,
        row.line,
        { dot: row.dot, chatSessionId: row.bot.chatSessionId },
        now,
        t,
        // Both of Home's rows say this line, never a count, so a tap opens the chat it comes from.
        intlLocale
      )
    : { limitText: null, previewPaneKey: undefined }
}

/** A bot or room on Home: the computer's Bots row. */
function HomeBotRowComponent(props: {
  row: HomeBotRow
  divider: boolean
  /** It sits on Feed's grouped panel, which its status ring matches. */
  grouped?: boolean
  /** Another row in its list has the same name on another computer, so its line names its own. */
  nameComputer?: boolean
  /** False where opening a row does something other than open the bot (Feed's side chat picker). */
  settings?: boolean
  onOpen: (row: HomeBotRow, paneKey?: string) => void
  /** Shows the list's menu with the bot's settings. */
  onLongPress?: (row: HomeBotRow) => void
}) {
  const colors = useMobileColors()
  const { row, onLongPress } = props
  const surface = props.grouped ? colors.sheetGroup : undefined
  const { limitText, previewPaneKey } = useHomeBotRowLimit(row)
  const state = botFaceState(row, NO_ASKS, row.needsYou > 0)
  // Counted asks stay off the line, as in the Bots tab: the ring says it asks.
  const said =
    limitText ?? (row.kind === 'bot' && row.lineText !== undefined ? row.lineText : row.preview)
  const onSettings = homeBotRowSettings(row, props.settings !== false, props.onOpen)
  return (
    <MobileBotRowView
      avatar={
        <MobileHomeBotFace
          row={row}
          state={state}
          size="row"
          stopped={limitText !== null}
          surface={surface}
        />
      }
      title={row.title}
      strong={state === 'ask' || row.unread}
      unread={row.unread}
      preview={
        // A shared agent's row names no computer: it runs on its owner's.
        (props.nameComputer || row.offline) && row.kind !== 'shared'
          ? [row.hostLabel, said].filter(Boolean).join(' · ')
          : said
      }
      age={row.age}
      dimmed={state === 'asleep'}
      divider={props.divider}
      onPress={() => props.onOpen(row, previewPaneKey)}
      onLongPress={
        onSettings && onLongPress
          ? () => {
              triggerMediumImpact()
              onLongPress(row)
            }
          : undefined
      }
      onSettings={onSettings}
      titleMark={
        row.kind === 'shared' ? (
          <Users size={14} color={colors.textSecondary} accessibilityLabel={row.preview} />
        ) : null
      }
    />
  )
}

// Each host refresh rebuilds the row objects, including bots whose data stayed the same.
export const MobileHomeBotRow = memo(HomeBotRowComponent, areStructurallyEqual)

/** Home's bot rows, kept from redrawing while their list is unchanged. */
export const MobileHomeBotRows = memo(function MobileHomeBotRows(props: {
  rows: readonly HomeBotRow[]
  grouped?: boolean
  /** No hairlines, as among the Bots tab's folders. */
  plain?: boolean
  /** Keys of the rows whose line names their computer. */
  nameComputer?: ReadonlySet<string>
  /** False where opening a row does something other than open the bot (Feed's side chat picker). */
  settings?: boolean
  onOpen: (row: HomeBotRow, paneKey?: string) => void
  /** Shows the list's menu with a bot's settings; absent where rows offer none. */
  onLongPress?: (row: HomeBotRow) => void
}) {
  return props.rows.map((row, index) => (
    <MobileHomeBotRow
      key={row.key}
      row={row}
      divider={!props.plain && index > 0}
      grouped={props.grouped}
      nameComputer={props.nameComputer?.has(row.key)}
      settings={props.settings}
      onOpen={props.onOpen}
      onLongPress={props.onLongPress}
    />
  ))
})

/** More than one computer's rows: stops at the second computer it meets. */
export function spansComputers(rows: readonly HomeBotRow[]): boolean {
  const first = rows[0]?.placeKey
  return rows.some((row) => row.placeKey !== first)
}

/** Keys of rows whose title another computer's row also has. */
export function sameNameKeys(rows: readonly HomeBotRow[]): Set<string> {
  const placeOf = new Map<string, string | null>()
  for (const { title, placeKey } of rows) {
    const place = placeOf.get(title)
    placeOf.set(title, place === undefined || place === placeKey ? placeKey : null)
  }
  return new Set(rows.filter((row) => placeOf.get(row.title) === null).map((row) => row.key))
}
