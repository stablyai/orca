import { Fragment, memo, useCallback, useMemo, useState } from 'react'
import type { ComponentProps, Ref } from 'react'
import { Text, View, type HostInstance } from 'react-native'
import { arrangeByFolders } from '../../../../src/shared/bots/folders/bot-folder-mirror'
import { botSearchTextMatcher } from '../../../../src/shared/bots/sidebar/bot-sidebar-search'
import { MobileBotRowView } from '../../bots/MobileBotRowView'
import { CountBadge } from '../../components/feedback/CountBadge'
import { RowBoundary } from '../../components/feedback/RowBoundary'
import { SectionHeader } from '../../components/list/ListGroup'
import { ListMoves } from '../../components/motion/ListMoves'
import { Presence } from '../../components/motion/AutoHeight'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import { homeBotFolderSummary, type HomeBotFolder } from './home-bot-folders'
import type { HomeBotRow } from './home-bot-rows'
import { botFaceState, MobileHomeBotFace } from './MobileHomeBotFace'
import { MobileHomeBotFolderRow } from './MobileHomeBotFolderRow'
import { MobileHomeBotListRow, NESTED_INSET, type HomeBotAskLine } from './MobileHomeBotListRow'
import { sameNameKeys } from './MobileHomeBotRow'
import type { HomeBotPlaces } from './home-bot-pins'
import { needsYouCountLabels, needsYouPreviewRows } from './needs-you-preview'
import { type ListOrderHold, useHeldListOrder } from '../tabs/use-list-order-hold'
import type { HomeBotPinHandlers } from './use-home-bot-pins'

type Entry =
  | { kind: 'bot'; at: number; row: HomeBotRow }
  | {
      kind: 'folder'
      at: number
      folder: HomeBotFolder & { rows: HomeBotRow[]; elsewhere: string[]; title: string }
    }

const newestFirst = (a: HomeBotRow, b: HomeBotRow) => b.activityAt - a.activityAt
const botRowKey = (row: HomeBotRow) => row.key
const botEntryKey = (entry: Entry) => (entry.kind === 'bot' ? entry.row.key : entry.folder.id)

/**
 * The Bots tab's list, as Sessions: pins, then "Needs you", one line per asking bot saying what it
 * asks; then every other bot and the desktop's folders in one list, newest first. A folder sits where
 * its newest bot would and opens in place, its bots indented under a thin line. A search shows one
 * flat list.
 */
export const MobileHomeBotsList = memo(function MobileHomeBotsList(props: {
  rows: readonly HomeBotRow[]
  listedRows: readonly HomeBotRow[]
  folders: readonly HomeBotFolder[]
  titles: ReadonlyMap<string, string>
  places: HomeBotPlaces
  pinsFolded: boolean
  onFoldPins: (folded: boolean) => void
  onPin: HomeBotPinHandlers
  query: string
  narrowed: boolean
  /** Each asking bot's line, by row key, newest ask first. */
  asks: ReadonlyMap<string, HomeBotAskLine>
  /** Every ask behind those lines, for the heading's badge. */
  askCount: number
  askingBotIds: ReadonlySet<string>
  /** Invites sit above the list. */
  underInvites: boolean
  holdOrder: ListOrderHold
  onOpen: (row: HomeBotRow, paneKey?: string) => void
  onViewAllNeedsYou?: () => void
  needsYouCovered?: boolean
  viewAllRef?: Ref<HostInstance>
  needsYouHeadingRef?: Ref<HostInstance>
  allBotsHeadingRef?: Ref<HostInstance>
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const { rows, listedRows, folders, asks, narrowed, titles, places, pinsFolded, onPin } = props
  const arranged = useMemo(() => {
    const askingByKey = new Map<string, HomeBotRow>()
    const rest: HomeBotRow[] = []
    const pinnedRows: HomeBotRow[] = []
    let pinnedAsks = 0
    for (const row of listedRows) {
      const ask = asks.get(row.key)
      if (places.has(row.key)) {
        pinnedRows.push(row)
        pinnedAsks += ask ? 1 + ask.more : 0
      } else if (ask) {
        askingByKey.set(row.key, row)
      } else {
        rest.push(row)
      }
    }
    const asking: HomeBotRow[] = []
    for (const key of asks.keys()) {
      const row = askingByKey.get(key)
      if (row) {
        asking.push(row)
      }
    }
    const { loose, folders: filed } = arrangeByFolders(
      rest,
      { folders: [...folders] },
      (row) => row.key
    )
    const foldersById = new Map(folders.map((folder) => [folder.id, folder]))
    const isElsewhere = (key: string) => places.has(key) || asks.has(key)
    for (const folder of folders) {
      // A pinned folder keeps its place even when all its bots are listed elsewhere.
      if (places.has(folder.pinKey) && folder.keys.every(isElsewhere)) {
        filed.push({ ...folder, rows: [] })
      }
    }
    const names = new Map<string, number>()
    for (const { name } of filed) {
      names.set(name, (names.get(name) ?? 0) + 1)
    }
    const entries: Entry[] = [
      ...loose.map((row): Entry => ({ kind: 'bot', at: row.activityAt, row })),
      ...pinnedRows.map((row): Entry => ({ kind: 'bot', at: row.activityAt, row })),
      ...filed.map((folder): Entry => {
        const members = [...folder.rows].sort(newestFirst)
        const source = foldersById.get(folder.id)
        const hostLabel = source?.hostLabel ?? ''
        return {
          kind: 'folder',
          at: members[0]?.activityAt ?? 0,
          folder: {
            ...folder,
            keys: source?.keys ?? [],
            pinKey: source?.pinKey ?? '',
            elsewhere: (source?.keys ?? []).filter(isElsewhere).map((key) => titles.get(key) ?? ''),
            hostLabel,
            rows: members,
            // Two desktops' folders with one name say whose each is.
            title:
              (names.get(folder.name) ?? 0) > 1 && hostLabel
                ? `${folder.name} · ${hostLabel}`
                : folder.name
          }
        }
      })
    ].sort((a, b) => b.at - a.at)
    if (places.size === 0) {
      return { asking, pinned: [], pinnedAsks, entries, all: entries }
    }
    const placeOf = (entry: Entry) =>
      places.get(entry.kind === 'bot' ? entry.row.key : entry.folder.pinKey)?.position ?? 0
    const pinned = entries.filter(placeOf).sort((a, b) => placeOf(a) - placeOf(b))
    const unpinned = entries.filter((entry) => !placeOf(entry))
    return { asking, pinned, pinnedAsks, entries: unpinned, all: entries }
  }, [listedRows, folders, asks, titles, places])
  const named = useMemo(() => {
    const keys = sameNameKeys(narrowed ? rows : listedRows)
    if (narrowed) {
      const found = botSearchTextMatcher(props.query, new Map())
      // A row its computer's name found says which computer that is.
      for (const { key, title, hostLabel } of rows) {
        if (!found(title) && found(hostLabel)) {
          keys.add(key)
        }
      }
    }
    return keys
  }, [narrowed, rows, listedRows, props.query])
  // Hold within each section so a new ask appears even when its folder is collapsed.
  const { holdOrder } = props
  const heldNarrowedRows = useHeldListOrder(rows, botRowKey, narrowed ? holdOrder : null)
  const asking = useHeldListOrder(arranged.asking, botRowKey, narrowed ? null : holdOrder)
  const entries = useHeldListOrder(arranged.entries, botEntryKey, narrowed ? null : holdOrder)
  const listed = useMemo(() => [asking, entries, pinsFolded], [asking, entries, pinsFolded])
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  const setFolded = useCallback((id: string, folded: boolean) => {
    setFolds((prev) => new Map(prev).set(id, folded))
  }, [])
  // Seed once per folder so a refresh cannot change the phone's disclosure state.
  let seeded: Map<string, boolean> | undefined
  for (const entry of arranged.all) {
    if (entry.kind === 'folder' && !folds.has(entry.folder.id)) {
      if (!seeded) {
        seeded = new Map(folds)
      }
      seeded.set(entry.folder.id, entry.folder.folded)
    }
  }
  if (seeded) {
    setFolds(seeded)
    return null
  }
  if (rows.length === 0) {
    return null
  }
  const botRow = (row: HomeBotRow) => (
    <RowBoundary key={row.key} of={[row]}>
      <MobileHomeBotListRow
        row={row}
        state={botFaceState(row, props.askingBotIds)}
        ask={asks.get(row.key)}
        nameComputer={named.has(row.key)}
        place={places.get(row.key)}
        marksPin={narrowed}
        onPin={onPin}
        onOpen={props.onOpen}
      />
    </RowBoundary>
  )
  if (narrowed) {
    return heldNarrowedRows.map((row) => botRow(row))
  }
  const { pinned, pinnedAsks } = arranged
  const shownPins = pinsFolded ? [] : pinned
  const askCount = props.askCount - pinnedAsks
  const fresh = (row: HomeBotRow) => row.unread && botFaceState(row, props.askingBotIds) !== 'ask'
  const pinsUnread =
    pinsFolded &&
    pinned.some((entry) => (entry.kind === 'bot' ? [entry.row] : entry.folder.rows).some(fresh))
  const elsewhereLine = (names: readonly string[]) =>
    t('home.bots.listedElsewhere', 'Listed separately: {{names}}', { names: names.join(', ') })
  const pinnedTitle = t('worktree.workspaceListSections.pinned', 'Pinned')
  const needsYouPreview = needsYouPreviewRows(asking)
  const canViewAll = needsYouPreview.hasMore && props.onViewAllNeedsYou !== undefined
  const needsYouCopy = needsYouCountLabels(askCount, asking.length, t)
  const needsYou = (
    <>
      {asking.length > 0 ? (
        <>
          <MobileHomeSectionHeading
            prominent
            title={needsYouCopy.title}
            badge={{ count: askCount, label: needsYouCopy.summary }}
            badgeInline={canViewAll}
            aside={canViewAll ? t('home.bots.viewAll', 'View all') : undefined}
            onAsidePress={canViewAll ? props.onViewAllNeedsYou : undefined}
            asideAccessibilityLabel={
              canViewAll
                ? t(
                    'home.bots.viewAllNeedsYou',
                    'View all {{title}}, {{asks}}, {{bots}}',
                    needsYouCopy
                  )
                : undefined
            }
            asideRef={props.viewAllRef}
            headingRef={props.needsYouHeadingRef}
            first={!props.underInvites && pinned.length === 0}
          />
          {props.needsYouCovered ? (
            <CoveredNeedsYouPreview
              rows={needsYouPreview.visible}
              asks={asks}
              askingBotIds={props.askingBotIds}
              named={named}
            />
          ) : (
            needsYouPreview.visible.map(botRow)
          )}
        </>
      ) : null}
      {(asking.length + pinned.length > 0 || props.underInvites) && entries.length > 0 ? (
        // Without its own heading, the rest would read as more of the section above.
        <MobileHomeSectionHeading
          prominent
          title={t('home.bots.allBots', 'All bots')}
          headingRef={props.allBotsHeadingRef}
          first={false}
        />
      ) : null}
    </>
  )
  return (
    <>
      {pinned.length > 0 ? (
        <SectionHeader
          variant="prominent"
          title={pinnedTitle}
          count={pinned.length}
          titleAccessory={pinsUnread ? <View style={styles.unread} /> : null}
          trailing={<CountBadge count={pinnedAsks} />}
          accessibilityLabel={[
            pinnedTitle,
            pinned.length,
            pinnedAsks === 1 &&
              t('agents.sections.needYouCount_one', '{{count}} needs you', { count: 1 }),
            pinnedAsks > 1 &&
              t('agents.sections.needYouCount_other', '{{count}} need you', { count: pinnedAsks }),
            pinsUnread && t('bots.chats.unread', 'Unread')
          ]
            .filter(Boolean)
            .join(', ')}
          expanded={!pinsFolded}
          onToggle={() => props.onFoldPins(!pinsFolded)}
          first={!props.underInvites}
        />
      ) : null}
      <ListMoves inline data={listed} />
      {Array.from({ length: shownPins.length + 1 + entries.length }, (_, at) => {
        const entry = shownPins[at] ?? entries[at - shownPins.length - 1]
        if (!entry) {
          return <Fragment key="needsYou">{needsYou}</Fragment>
        }
        if (entry.kind === 'bot') {
          return botRow(entry.row)
        }
        const { folder } = entry
        const folded = folds.get(folder.id) ?? folder.folded
        const items = folded
          ? null
          : folder.rows.map((row) => ({
              row,
              state: botFaceState(row, props.askingBotIds),
              nameComputer: named.has(row.key)
            }))
        return (
          <Fragment key={folder.id}>
            <MobileHomeBotFolderRow
              name={folder.title}
              icon={folder.icon}
              color={folder.color}
              id={folder.id}
              {...homeBotFolderSummary(folder.rows, folded)}
              size={folder.keys.length}
              hasGroup={folder.keys.some((key) => key.includes('\ngroup:'))}
              pinKey={folder.pinKey}
              place={places.get(folder.pinKey)}
              onPin={onPin}
              folded={folded}
              t={t}
              onFoldChange={setFolded}
            />
            <FolderMembers
              items={items}
              holdOrder={holdOrder}
              onPin={onPin}
              onOpen={props.onOpen}
            />
            <Presence>
              {items && folder.elsewhere.length > 0 ? (
                <Text accessibilityLabel={elsewhereLine(folder.elsewhere)} style={styles.elsewhere}>
                  {elsewhereLine(folder.elsewhere.slice(0, 3))}
                  {folder.elsewhere.length > 3 ? ` +${folder.elsewhere.length - 3}` : null}
                </Text>
              ) : null}
            </Presence>
          </Fragment>
        )
      })}
    </>
  )
})

type RowProps = ComponentProps<typeof MobileHomeBotListRow>
type FolderMemberItem = Pick<RowProps, 'row' | 'state' | 'nameComputer'>
const EMPTY_FOLDER_ITEMS: readonly FolderMemberItem[] = []
const folderMemberKey = (item: FolderMemberItem) => item.row.key

type FolderMembersProps = {
  items: readonly FolderMemberItem[] | null
  holdOrder: ListOrderHold
  onPin: HomeBotPinHandlers
  onOpen: RowProps['onOpen']
}

// Home keeps unchanged rows by reference. Leave deep comparisons to the individual rows.
function sameFolderMembers(a: FolderMembersProps, b: FolderMembersProps): boolean {
  if (a.holdOrder !== b.holdOrder || a.onOpen !== b.onOpen || a.onPin !== b.onPin) {
    return false
  }
  const next = b.items
  if (!a.items || !next) {
    return a.items === next
  }
  return (
    a.items.length === next.length &&
    a.items.every((item, index) => {
      const other = next[index]!
      return (
        item.row === other.row &&
        item.state === other.state &&
        item.nameComputer === other.nameComputer
      )
    })
  )
}

function FolderMembersComponent({ items, holdOrder, onPin, onOpen }: FolderMembersProps) {
  const heldItems = useHeldListOrder(
    items ?? EMPTY_FOLDER_ITEMS,
    folderMemberKey,
    items ? holdOrder : null
  )
  const visible = items === null ? null : heldItems
  return (
    <Presence>
      {visible?.map(({ row, state, nameComputer }, at) => (
        <RowBoundary key={row.key} of={[row]}>
          <MobileHomeBotListRow
            row={row}
            state={state}
            nameComputer={nameComputer}
            nested={at === visible.length - 1 ? 'last' : 'middle'}
            onPin={onPin}
            onOpen={onOpen}
          />
        </RowBoundary>
      )) ?? null}
    </Presence>
  )
}

const FolderMembers = memo(FolderMembersComponent, sameFolderMembers)

const NOOP = () => {}

function CoveredNeedsYouPreview(props: {
  rows: readonly HomeBotRow[]
  asks: ReadonlyMap<string, HomeBotAskLine>
  askingBotIds: ReadonlySet<string>
  named: ReadonlySet<string>
}) {
  return props.rows.map((row) => {
    const ask = props.asks.get(row.key)
    const state = botFaceState(row, props.askingBotIds)
    const said = ask?.text ?? row.preview
    const line =
      (props.named.has(row.key) || row.offline) && row.kind !== 'shared'
        ? [row.hostLabel, said].filter(Boolean).join(' · ')
        : said
    return (
      <MobileBotRowView
        key={row.key}
        avatar={<MobileHomeBotFace row={row} state={state} size="row" />}
        title={row.title}
        unread={row.unread}
        strong={state === 'ask' || state === 'new'}
        preview={line}
        more={ask && ask.more > 0 ? `+${ask.more}` : null}
        age={ask?.age ?? row.age}
        dimmed={state === 'asleep'}
        disabled
        onPress={NOOP}
      />
    )
  })
}

const stylesSheet = themedStyleSheet((colors) => ({
  unread: { width: 9, height: 9, borderRadius: radii.pill, backgroundColor: colors.agentDone },
  elsewhere: {
    ...type.rowSubtitle,
    color: colors.textMuted,
    paddingLeft: NESTED_INSET,
    paddingRight: spacing.lg,
    paddingBottom: spacing.md
  }
}))
