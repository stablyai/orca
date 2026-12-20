import { memo, useMemo, useState } from 'react'
import { Users } from 'lucide-react-native'
import { botHomeWorktreeId } from '../../bots/host-bots-read'
import { mobileBotRowLimitAndPane } from '../../bots/mobile-bot-row-line'
import { useMobileBotUsageLimitStop } from '../../bots/use-mobile-bot-usage-limit-stop'
import { useSharedNowSnapshot } from '../../hooks/use-now'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { mobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import { MobileBotFaceStack } from '../../bots/MobileBotFaceStack'
import { MobileBotRowView } from '../../bots/MobileBotHomeRow'
import { HostContextPill } from '../../worktree/row-presentation/HostContextPill'
import {
  MobileBotNeedsYouCount,
  MobileBotRowAvatar,
  MobileBotRowStatus
} from '../../bots/MobileBotRowBadges'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { View } from 'react-native'
import {
  arrangeByFolders,
  type BotFolderMirror
} from '../../../../src/shared/bots/bot-folder-mirror'
import { SectionHeader } from '../../components/list/ListGroup'
import { CountBadge } from '../../components/feedback/CountBadge'
import { spacing } from '../../theme/mobile-theme'
import { useThemedStyles } from '../../theme/themed-styles'
import { homeListStylesSheet } from '../home-list-styles'
import type { HomeBots, HomeBotRow } from './home-bot-rows'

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
      accessibilityContext={props.nameComputer && row.kind !== 'shared' ? row.hostLabel : undefined}
      unread={row.unread}
      previewLeading={
        props.nameComputer && row.kind !== 'shared' && row.hostLabel ? (
          <HostContextPill
            hostId={row.executionHost}
            label={row.hostLabel}
            healthLabel={undefined}
          />
        ) : null
      }
      preview={limitText ?? row.preview}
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

function folderMemberKey(row: HomeBotRow): string | null {
  if (row.kind === 'shared') {
    return null
  }
  return `${row.executionHost}/${row.kind === 'bot' ? row.bot.id : row.group.id}`
}

function waiting(row: HomeBotRow): number {
  if (row.kind === 'group') {
    return Number(row.dot === 'permission')
  }
  return row.kind === 'bot' && !row.bot.paused ? row.needsYou : 0
}

export function MobileHomeBotList({
  rows,
  listedRows,
  narrowed,
  computers,
  onOpen
}: {
  rows: HomeBots['rows']
  listedRows: HomeBots['rows']
  narrowed: boolean
  computers: HomeBots['computers']
  onOpen: (row: HomeBotRow, paneKey?: string) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const list = useThemedStyles(homeListStylesSheet)
  const sections = useMemo(() => {
    const mirrors = new Map<string, BotFolderMirror>()
    for (const { pairedHostId, executionHost, answer } of computers) {
      if (executionHost === LOCAL_EXECUTION_HOST_ID && answer.kind === 'bots' && answer.folders) {
        mirrors.set(pairedHostId, answer.folders)
      }
    }
    return homeBotRowsByComputer(listedRows).map((computer) => {
      const host = computer.rows[0].pairedHostId
      const { loose, folders } = arrangeByFolders(computer.rows, mirrors.get(host), (row) =>
        row.pairedHostId === host ? folderMemberKey(row) : null
      )
      return {
        ...computer,
        loose,
        folders: folders.map((folder) => ({ ...folder, key: `${host}/${folder.id}` }))
      }
    })
  }, [listedRows, computers])
  const visible = useMemo(
    () =>
      narrowed
        ? homeBotRowsByComputer(rows).map((computer) => ({
            ...computer,
            loose: computer.rows,
            folders: []
          }))
        : sections,
    [narrowed, rows, sections]
  )
  const grouped = sections.length > 1
  const prominent = sections.some((section) => section.folders.length > 0)
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  // Seed once per folder so a refresh cannot change the phone's disclosure state.
  let seeded: Map<string, boolean> | undefined
  for (const section of sections) {
    for (const folder of section.folders) {
      if (!folds.has(folder.key)) {
        seeded ??= new Map(folds)
        seeded.set(folder.key, folder.folded)
      }
    }
  }
  if (seeded) {
    setFolds(seeded)
  }

  function card(members: HomeBots['rows'], first = false) {
    return members.length ? (
      <View style={[list.group, first && { marginTop: spacing.sm }]}>
        <MobileHomeBotRows rows={members} grouped onOpen={onOpen} />
      </View>
    ) : null
  }
  return visible.map(({ placeKey, label, rows: members, loose, folders }, index) => (
    <View key={placeKey}>
      {grouped ? (
        <SectionHeader
          title={label}
          count={members.length}
          first={index === 0}
          variant={prominent ? 'prominent' : 'default'}
          accessibilityLabel={`${label}, ${members.length}`}
        />
      ) : null}
      {card(loose, !grouped)}
      {folders.map(({ key, name, rows }, i) => {
        const folded = folds.get(key)
        const count = folded ? rows.reduce((n, row) => n + waiting(row), 0) : 0
        const unread = folded && !count && rows.some((row) => row.unread)
        const status = count
          ? t('bots.panel.needYou', '{{count}} need you', {
              count,
              defaultValue_one: '{{count}} needs you'
            })
          : unread
            ? t('bots.chats.unread', 'Unread')
            : undefined
        return (
          <View key={key}>
            <SectionHeader
              title={name}
              count={rows.length}
              first={!grouped && !loose.length && i === 0}
              expanded={!folded}
              onToggle={() => setFolds((prev) => new Map(prev).set(key, !prev.get(key)))}
              accessibilityLabel={[name, rows.length, status].filter(Boolean).join(', ')}
              trailing={count ? <CountBadge count={count} /> : undefined}
              titleAccessory={
                unread ? (
                  <View
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: 4,
                      alignSelf: 'center',
                      backgroundColor: colors.accentBlue
                    }}
                  />
                ) : undefined
              }
            />
            {folded ? null : card(rows)}
          </View>
        )
      })}
    </View>
  ))
}
