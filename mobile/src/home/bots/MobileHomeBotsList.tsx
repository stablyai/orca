import { type ComponentProps, memo, useCallback, useMemo, useState } from 'react'
import { View } from 'react-native'
import {
  arrangeByFolders,
  type ArrangedBotFolder
} from '../../../../src/shared/bots/bot-folder-mirror'
import { Presence } from '../../components/motion/AutoHeight'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import { homeBotFolderSummary, type HomeBotFolder } from './home-bot-folders'
import type { HomeBotRow } from './home-bot-rows'
import { botFaceState } from './MobileHomeBotFace'
import { MobileHomeBotFolderRow } from './MobileHomeBotFolderRow'
import { MobileHomeBotListRow, type HomeBotAskLine } from './MobileHomeBotListRow'
import { sameNameKeys } from './MobileHomeBotRow'
import { BOT_LANE } from '../../bots/avatars/BotFace'
import { spacing } from '../../theme/mobile-theme'

type BotEntry = { kind: 'bot'; at: number; row: HomeBotRow }
type FolderEntry = {
  kind: 'folder'
  at: number
  folder: ArrangedBotFolder<HomeBotRow>
  descendants: HomeBotRow[]
  children: Entry[]
}
type Entry = BotEntry | FolderEntry

const newestFirst = (a: HomeBotRow, b: HomeBotRow) => b.activityAt - a.activityAt
const newestEntryFirst = (a: Entry, b: Entry) => b.at - a.at
const botEntry = (row: HomeBotRow): BotEntry => ({ kind: 'bot', at: row.activityAt, row })

/**
 * The Bots tab's list, laid out as Sessions: "Needs you" first, one line per asking bot saying what it
 * asks; then every other bot and the desktop's folders in one list, newest first. A folder sits where
 * its newest bot would and opens in place, its bots indented under a thin line. A search shows one
 * flat list.
 */
export const MobileHomeBotsList = memo(function MobileHomeBotsList(props: {
  rows: readonly HomeBotRow[]
  listedRows: readonly HomeBotRow[]
  folders: readonly HomeBotFolder[]
  query: string
  narrowed: boolean
  /** Each asking bot's line, by row key, newest ask first. */
  asks: ReadonlyMap<string, HomeBotAskLine>
  /** Every ask behind those lines, for the heading's badge. */
  askCount: number
  askingBotIds: ReadonlySet<string>
  /** Invites sit above the list. */
  underInvites: boolean
  onOpen: (row: HomeBotRow, paneKey?: string) => void
}) {
  const t = useMobileTranslation()
  const { rows, listedRows, folders, asks, narrowed } = props
  const arranged = useMemo(() => {
    const askingByKey = new Map<string, HomeBotRow>()
    const rest: HomeBotRow[] = []
    for (const row of listedRows) {
      if (asks.has(row.key)) {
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
    const names = new Map<string, number>()
    function folderEntry(folder: ArrangedBotFolder<HomeBotRow>): FolderEntry {
      names.set(folder.name, (names.get(folder.name) ?? 0) + 1)
      const childFolders = folder.children.map(folderEntry)
      const descendants = [
        ...folder.rows,
        ...childFolders.flatMap((child) => child.descendants)
      ].sort(newestFirst)
      return {
        kind: 'folder',
        at: descendants[0]?.activityAt ?? 0,
        folder,
        descendants,
        children: [...folder.rows.map(botEntry), ...childFolders].sort(newestEntryFirst)
      }
    }
    const entries = [...loose.map(botEntry), ...filed.map(folderEntry)].sort(newestEntryFirst)
    return { asking, entries, names, foldersById }
  }, [listedRows, folders, asks])
  const named = useMemo(() => {
    const keys = sameNameKeys(narrowed ? rows : listedRows)
    const words = props.query.trim().toLowerCase()
    if (narrowed && words) {
      // A row its computer's name found says which computer that is.
      for (const { key, title, hostLabel } of rows) {
        if (!title.toLowerCase().includes(words) && hostLabel.toLowerCase().includes(words)) {
          keys.add(key)
        }
      }
    }
    return keys
  }, [narrowed, rows, listedRows, props.query])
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
      onOpen={props.onOpen}
    />
  )
  if (narrowed) {
    return rows.map((row) => botRow(row))
  }
  const { asking, entries, names, foldersById } = arranged
  const renderEntry = (entry: Entry, depth: number, nested?: 'middle' | 'last') => {
    if (entry.kind === 'bot') {
      return botRow(entry.row, nested)
    }
    const { folder, descendants, children } = entry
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
          folded={folded}
          t={t}
          onFoldChange={setFolded}
        />
        {folder.children.length ? (
          <Presence>
            {folded
              ? null
              : children.map((child, at) =>
                  renderEntry(child, depth + 1, at === children.length - 1 ? 'last' : 'middle')
                )}
          </Presence>
        ) : (
          <FolderMembers
            items={
              folded
                ? null
                : descendants.map((row) => ({
                    row,
                    state: botFaceState(row, props.askingBotIds),
                    nameComputer: named.has(row.key)
                  }))
            }
            onOpen={props.onOpen}
          />
        )}
      </View>
    )
  }
  return (
    <>
      {asking.length > 0 ? (
        <>
          <MobileHomeSectionHeading
            prominent
            title={t('agents.sections.needsYou', 'Needs you')}
            badge={{
              count: props.askCount,
              label:
                props.askCount === 1
                  ? t('agents.sections.needYouCount_one', '{{count}} needs you', { count: 1 })
                  : t('agents.sections.needYouCount_other', '{{count}} need you', {
                      count: props.askCount
                    })
            }}
            first={!props.underInvites}
          />
          {asking.map((row) => botRow(row))}
        </>
      ) : null}
      {(asking.length > 0 || props.underInvites) && entries.length > 0 ? (
        // Without its own heading, the rest would read as more of the section above.
        <MobileHomeSectionHeading
          prominent
          title={t('home.bots.allBots', 'All bots')}
          first={false}
        />
      ) : null}
      {entries.map((entry) => renderEntry(entry, 0))}
    </>
  )
})

type RowProps = ComponentProps<typeof MobileHomeBotListRow>
type FolderMembersProps = {
  items: readonly Pick<RowProps, 'row' | 'state' | 'nameComputer'>[] | null
  onOpen: RowProps['onOpen']
}

// Home keeps unchanged rows by reference. Leave deep comparisons to the individual rows.
function sameFolderMembers(a: FolderMembersProps, b: FolderMembersProps): boolean {
  if (a.onOpen !== b.onOpen) {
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

function FolderMembersComponent({ items, onOpen }: FolderMembersProps) {
  return (
    <Presence>
      {items?.map(({ row, state, nameComputer }, at) => (
        <MobileHomeBotListRow
          key={row.key}
          row={row}
          state={state}
          nameComputer={nameComputer}
          nested={at === items.length - 1 ? 'last' : 'middle'}
          onOpen={onOpen}
        />
      )) ?? null}
    </Presence>
  )
}

const FolderMembers = memo(FolderMembersComponent, sameFolderMembers)
