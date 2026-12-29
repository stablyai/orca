import { Fragment, memo, useCallback, useMemo, useState } from 'react'
import type { ComponentProps, Ref } from 'react'
import { Text, View, type HostInstance } from 'react-native'
import {
  arrangeByFolders,
  type ArrangedBotFolder
} from '../../../../src/shared/bots/folders/bot-folder-mirror'
import {
  botFolderId,
  botFolderPath,
  indexBotFolders
} from '../../../../src/shared/bots/folders/bot-folder-tree'
import { botSearchTextMatcher } from '../../../../src/shared/bots/sidebar/bot-sidebar-search'
import { MobileBotRowView } from '../../bots/MobileBotRowView'
import { CountBadge } from '../../components/feedback/CountBadge'
import { SectionHeader } from '../../components/list/ListGroup'
import { Presence } from '../../components/motion/AutoHeight'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import {
  homeBotFolderSummary,
  separatelyListedFolderKeys,
  type HomeBotFolder
} from './home-bot-folders'
import type { HomeBotRow } from './home-bot-rows'
import { botFaceState, MobileHomeBotFace } from './MobileHomeBotFace'
import { MobileHomeBotFolderRow } from './MobileHomeBotFolderRow'
import { MobileHomeBotListRow, NESTED_INSET, type HomeBotAskLine } from './MobileHomeBotListRow'
import { sameNameKeys } from './MobileHomeBotRow'
import { BOT_LANE } from '../../bots/avatars/BotFace'
import type { HomeBotPlaces } from './home-bot-pins'
import { needsYouCountLabels, needsYouPreviewRows } from './needs-you-preview'
import { type ListOrderHold, useHeldListOrder } from '../tabs/use-list-order-hold'
import type { HomeBotPinHandlers } from './use-home-bot-pins'

type BotEntry = { kind: 'bot'; at: number; row: HomeBotRow }
type FolderEntry = {
  kind: 'folder'
  at: number
  folder: ArrangedBotFolder<HomeBotRow>
  pinKey: string
  elsewhere: string[]
  size: number
  hasGroup: boolean
  descendants: HomeBotRow[]
  children: Entry[]
}
type Entry = BotEntry | FolderEntry

const newestFirst = (a: HomeBotRow, b: HomeBotRow) => b.activityAt - a.activityAt
const newestEntryFirst = (a: Entry, b: Entry) => b.at - a.at
const botEntry = (row: HomeBotRow): BotEntry => ({ kind: 'bot', at: row.activityAt, row })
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
    const { byId: foldersById, byKey } = indexBotFolders(folders)
    const separateFolders = new Set(
      folders.filter(({ pinKey }) => places.has(pinKey)).map(({ id }) => id)
    )
    const separate = new Set([
      ...pinnedRows.map(({ key }) => key),
      ...askingByKey.keys(),
      ...Array.from(separateFolders, (id) => foldersById.get(id)!.pinKey)
    ])
    const shownFolders = folders.map((folder) => ({
      ...folder,
      keys: folder.keys.filter((key) => !separateFolders.has(botFolderId(key) ?? ''))
    }))
    const { loose, folders: filed } = arrangeByFolders(
      rest,
      { folders: shownFolders },
      (row) => row.key,
      separateFolders
    )
    const counts = new Map<string, { size: number; hasGroup: boolean }>()
    for (const row of listedRows) {
      for (const { id } of botFolderPath(byKey, row.key)) {
        const count = counts.get(id) ?? { size: 0, hasGroup: false }
        count.size++
        count.hasGroup ||= row.kind === 'group'
        counts.set(id, count)
      }
    }
    const names = new Map<string, number>()
    function folderEntry(folder: ArrangedBotFolder<HomeBotRow>): FolderEntry {
      names.set(folder.name, (names.get(folder.name) ?? 0) + 1)
      const childFolders = folder.children.map(folderEntry)
      const descendants = [
        ...folder.rows,
        ...childFolders.flatMap((child) => child.descendants)
      ].sort(newestFirst)
      const source = foldersById.get(folder.id)!
      const elsewhere = separatelyListedFolderKeys(
        source,
        folder.children,
        foldersById,
        separate
      ).flatMap((key) => titles.get(key) || [])
      return {
        kind: 'folder',
        at: descendants[0]?.activityAt ?? 0,
        folder,
        pinKey: source.pinKey,
        elsewhere,
        ...(counts.get(folder.id) ?? { size: 0, hasGroup: false }),
        descendants,
        children: [...folder.rows.map(botEntry), ...childFolders].sort(newestEntryFirst)
      }
    }
    const entries = [
      ...loose.map(botEntry),
      ...pinnedRows.map(botEntry),
      ...filed.map(folderEntry)
    ].sort(newestEntryFirst)
    const placeOf = (entry: Entry) =>
      places.get(entry.kind === 'bot' ? entry.row.key : entry.pinKey)?.position ?? 0
    const pinned = entries.filter(placeOf).sort((a, b) => placeOf(a) - placeOf(b))
    const unpinned = entries.filter((entry) => !placeOf(entry))
    return { asking, pinned, pinnedAsks, entries: unpinned, names, foldersById }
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
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  const setFolded = useCallback((id: string, folded: boolean) => {
    setFolds((prev) => new Map(prev).set(id, folded))
  }, [])
  // Seed once per folder so a refresh cannot change the phone's disclosure state.
  let seeded: Map<string, boolean> | undefined
  for (const folder of folders) {
    if (!folds.has(folder.id)) {
      seeded ??= new Map(folds)
      seeded.set(folder.id, folder.folded)
    }
  }
  if (seeded) {
    setFolds(seeded)
    return null
  }
  if (rows.length === 0) {
    return null
  }
  const botRow = (row: HomeBotRow, nested?: 'middle' | 'last') => (
    <MobileHomeBotListRow
      key={row.key}
      row={row}
      state={botFaceState(row, props.askingBotIds)}
      ask={asks.get(row.key)}
      nameComputer={named.has(row.key)}
      nested={nested}
      place={places.get(row.key)}
      marksPin={narrowed}
      onPin={onPin}
      onOpen={props.onOpen}
    />
  )
  if (narrowed) {
    return heldNarrowedRows.map((row) => botRow(row))
  }
  const { pinned, pinnedAsks, names, foldersById } = arranged
  const shownPins = pinsFolded ? [] : pinned
  const askCount = props.askCount - pinnedAsks
  const fresh = (row: HomeBotRow) => row.unread && botFaceState(row, props.askingBotIds) !== 'ask'
  const pinsUnread =
    pinsFolded &&
    pinned.some((entry) => (entry.kind === 'bot' ? [entry.row] : entry.descendants).some(fresh))
  const elsewhereLine = (names: readonly string[]) =>
    t('home.bots.listedElsewhere', 'Listed separately: {{names}}', { names: names.join(', ') })
  const pinnedTitle = t('worktree.workspaceListSections.pinned', 'Pinned')
  const renderEntry = (
    entry: Entry,
    depth: number,
    nested?: 'middle' | 'last'
  ): React.ReactNode => {
    if (entry.kind === 'bot') {
      return botRow(entry.row, nested)
    }
    const { folder, descendants, children, pinKey, elsewhere, size, hasGroup } = entry
    const folded = folds.get(folder.id) ?? folder.folded
    const hostLabel = foldersById.get(folder.id)?.hostLabel
    const title =
      (names.get(folder.name) ?? 0) > 1 && hostLabel ? `${folder.name} · ${hostLabel}` : folder.name
    return (
      <View
        key={folder.id}
        style={depth > 0 && depth <= 3 ? { paddingStart: BOT_LANE + spacing.md } : undefined}
      >
        <MobileHomeBotFolderRow
          name={title}
          icon={folder.icon}
          color={folder.color}
          id={folder.id}
          {...homeBotFolderSummary(descendants, folded)}
          size={size}
          hasGroup={hasGroup}
          pinKey={pinKey}
          place={places.get(pinKey)}
          onPin={onPin}
          folded={folded}
          t={t}
          onFoldChange={setFolded}
        />
        <FolderMembers
          entries={folded ? null : children}
          holdOrder={holdOrder}
          depth={depth + 1}
          renderEntry={renderEntry}
          askingBotIds={props.askingBotIds}
          named={named}
          onPin={onPin}
          onOpen={props.onOpen}
        />
        <Presence>
          {!folded && elsewhere.length > 0 ? (
            <Text accessibilityLabel={elsewhereLine(elsewhere)} style={styles.elsewhere}>
              {elsewhereLine(elsewhere.slice(0, 3))}
              {elsewhere.length > 3 ? ` +${elsewhere.length - 3}` : null}
            </Text>
          ) : null}
        </Presence>
      </View>
    )
  }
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
            needsYouPreview.visible.map((row) => botRow(row))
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
      {Array.from({ length: shownPins.length + 1 + entries.length }, (_, at) => {
        const entry = shownPins[at] ?? entries[at - shownPins.length - 1]
        if (!entry) {
          return <Fragment key="needsYou">{needsYou}</Fragment>
        }
        return renderEntry(entry, 0)
      })}
    </>
  )
})

const EMPTY_ENTRIES: readonly Entry[] = []
type RowProps = ComponentProps<typeof MobileHomeBotListRow>

// The last child can move to Needs you and back during a single scroll.
function FolderMembers({
  entries,
  holdOrder,
  depth,
  renderEntry,
  askingBotIds,
  named,
  onPin,
  onOpen
}: {
  entries: readonly Entry[] | null
  holdOrder: ListOrderHold
  depth: number
  renderEntry: (entry: Entry, depth: number, nested: 'middle' | 'last') => React.ReactNode
  askingBotIds: ReadonlySet<string>
  named: ReadonlySet<string>
  onPin: HomeBotPinHandlers
  onOpen: RowProps['onOpen']
}) {
  const held = useHeldListOrder(entries ?? EMPTY_ENTRIES, botEntryKey, entries ? holdOrder : null)
  return (
    <Presence>
      {entries &&
        (held.every((entry) => entry.kind === 'bot') ? (
          <DirectFolderRows
            items={held.map(({ row }) => ({
              row,
              state: botFaceState(row, askingBotIds),
              nameComputer: named.has(row.key)
            }))}
            onPin={onPin}
            onOpen={onOpen}
          />
        ) : (
          held.map((child, at) =>
            renderEntry(child, depth, at === held.length - 1 ? 'last' : 'middle')
          )
        ))}
    </Presence>
  )
}

type FolderMemberItem = Pick<RowProps, 'row' | 'state' | 'nameComputer'>

type DirectFolderRowsProps = {
  items: readonly FolderMemberItem[]
  onPin: HomeBotPinHandlers
  onOpen: RowProps['onOpen']
}

// Home keeps unchanged rows by reference. Leave deep comparisons to the individual rows.
function sameFolderMembers(a: DirectFolderRowsProps, b: DirectFolderRowsProps): boolean {
  if (a.onOpen !== b.onOpen || a.onPin !== b.onPin) {
    return false
  }
  const next = b.items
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

const DirectFolderRows = memo(function DirectFolderRows({
  items,
  onPin,
  onOpen
}: DirectFolderRowsProps) {
  return items.map(({ row, state, nameComputer }, at) => (
    <MobileHomeBotListRow
      key={row.key}
      row={row}
      state={state}
      nameComputer={nameComputer}
      nested={at === items.length - 1 ? 'last' : 'middle'}
      onPin={onPin}
      onOpen={onOpen}
    />
  ))
}, sameFolderMembers)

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
