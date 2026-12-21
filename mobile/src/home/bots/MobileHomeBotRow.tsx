import { Fragment, memo, useMemo, useState } from 'react'
import { Users } from 'lucide-react-native'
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
import { useWindowDimensions, View } from 'react-native'
import { arrangeByFolders } from '../../../../src/shared/bots/bot-folder-mirror'
import { spacing } from '../../theme/mobile-theme'
import { useThemedStyles } from '../../theme/themed-styles'
import { homeListStylesSheet } from '../home-list-styles'
import type { HomeBotFolder } from './home-bot-folders'
import type { HomeBots, HomeBotRow } from './home-bot-rows'
import { homeBotRowSettings } from './home-bot-row-settings'
import { MobileHomeBotFolderRow } from './MobileHomeBotFolderRow'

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
  /** False where opening a row does something other than open the bot (Feed's side chat picker). */
  settings?: boolean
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
      avatarDimmed={row.offline}
      title={row.title}
      unread={row.unread}
      preview={
        // A shared agent's row names no computer: it runs on its owner's.
        (props.nameComputer || row.offline) && row.kind !== 'shared'
          ? [row.hostLabel, limitText ?? row.preview].filter(Boolean).join(' · ')
          : (limitText ?? row.preview)
      }
      asking={limitText === null && row.kind === 'bot' && row.asking}
      age={row.age}
      dimmed={row.kind === 'bot' && row.bot.paused}
      divider={props.divider}
      onPress={() => props.onOpen(row, previewPaneKey)}
      onSettings={homeBotRowSettings(row, props.settings !== false, props.onOpen)}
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
  /** No hairlines, as among the Bots tab's folders. */
  plain?: boolean
  /** Keys of the rows whose line names their computer. */
  nameComputer?: ReadonlySet<string>
  /** False where opening a row does something other than open the bot (Feed's side chat picker). */
  settings?: boolean
  onOpen: (row: HomeBotRow, paneKey?: string) => void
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

function waiting(row: HomeBotRow): number {
  if (row.kind === 'group') {
    return Number(row.dot === 'permission')
  }
  return row.kind === 'bot' && !row.bot.paused ? row.needsYou : 0
}

/** Every computer's bots as one list: loose rows that need you, the desktops' folders, then the rest. */
export function MobileHomeBotList({
  rows,
  listedRows,
  folders,
  query,
  narrowed,
  onOpen
}: {
  rows: HomeBots['rows']
  listedRows: HomeBots['rows']
  folders: readonly HomeBotFolder[]
  query: string
  narrowed: boolean
  onOpen: (row: HomeBotRow, paneKey?: string) => void
}) {
  const list = useThemedStyles(homeListStylesSheet)
  const t = useMobileTranslation()
  const { fontScale } = useWindowDimensions()
  const arranged = useMemo(() => {
    const { loose, folders: filed } = arrangeByFolders(
      listedRows,
      { folders: [...folders] },
      (row) => row.key
    )
    const hostLabels = new Map(folders.map((folder) => [folder.id, folder.hostLabel]))
    const names = new Map<string, number>()
    for (const { name } of filed) {
      names.set(name, (names.get(name) ?? 0) + 1)
    }
    const needsYou = (row: HomeBotRow) => row.needsYou > 0 || waiting(row) > 0
    return {
      first: loose.filter(needsYou),
      rest: loose.filter((row) => !needsYou(row)),
      folders: filed.map((folder) => ({
        ...folder,
        waiting: folder.rows.reduce((sum, row) => sum + waiting(row), 0),
        hostLabel: (names.get(folder.name) ?? 0) > 1 ? hostLabels.get(folder.id) : undefined
      }))
    }
  }, [listedRows, folders])
  const named = useMemo(() => {
    const keys = sameNameKeys(narrowed ? rows : listedRows)
    const words = query.trim().toLowerCase()
    if (narrowed && words) {
      // A row its computer's name found says which computer that is.
      for (const { key, title, hostLabel } of rows) {
        if (!title.toLowerCase().includes(words) && hostLabel.toLowerCase().includes(words)) {
          keys.add(key)
        }
      }
    }
    return keys
  }, [narrowed, rows, listedRows, query])
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  // Seed once per folder so a refresh cannot change the phone's disclosure state.
  let seeded: Map<string, boolean> | undefined
  for (const folder of arranged.folders) {
    if (!folds.has(folder.id)) {
      seeded ??= new Map(folds)
      seeded.set(folder.id, folder.folded)
    }
  }
  if (seeded) {
    setFolds(seeded)
  }
  if (rows.length === 0) {
    return null
  }
  const plainRows = (members: HomeBots['rows']) => (
    <MobileHomeBotRows rows={members} grouped plain nameComputer={named} onOpen={onOpen} />
  )
  return (
    <View style={[list.group, { marginTop: spacing.sm }]}>
      {narrowed ? (
        plainRows(rows)
      ) : (
        <>
          {plainRows(arranged.first)}
          {arranged.folders.map((folder) => {
            const folded = folds.get(folder.id) ?? folder.folded
            return (
              <Fragment key={folder.id}>
                <MobileHomeBotFolderRow
                  {...folder}
                  t={t}
                  fontScale={fontScale}
                  folded={folded}
                  onToggle={() => setFolds((prev) => new Map(prev).set(folder.id, !folded))}
                />
                {folded ? null : (
                  <View style={{ paddingLeft: spacing.md }}>{plainRows(folder.rows)}</View>
                )}
              </Fragment>
            )
          })}
          {plainRows(arranged.rest)}
        </>
      )}
    </View>
  )
}
