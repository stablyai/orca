import { type ComponentProps, Fragment, memo, useCallback, useMemo, useState } from 'react'
import { arrangeByFolders } from '../../../../src/shared/bots/bot-folder-mirror'
import { Presence } from '../../components/motion/AutoHeight'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import { homeBotFolderSummary, type HomeBotFolder } from './home-bot-folders'
import type { HomeBotRow } from './home-bot-rows'
import { botFaceState } from './MobileHomeBotFace'
import { MobileHomeBotFolderRow } from './MobileHomeBotFolderRow'
import { MobileHomeBotListRow, type HomeBotAskLine } from './MobileHomeBotListRow'
import { sameNameKeys, spansComputers } from './MobileHomeBotRow'

type Entry =
  | { kind: 'bot'; at: number; row: HomeBotRow }
  | {
      kind: 'folder'
      at: number
      folder: HomeBotFolder & { rows: HomeBotRow[]; title: string }
    }

const newestFirst = (a: HomeBotRow, b: HomeBotRow) => b.activityAt - a.activityAt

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
  const multiMachine = spansComputers(listedRows.filter((row) => row.kind !== 'shared'))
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
    for (const { name } of filed) {
      names.set(name, (names.get(name) ?? 0) + 1)
    }
    const entries: Entry[] = [
      ...loose.map((row): Entry => ({ kind: 'bot', at: row.activityAt, row })),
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
    return { asking, entries }
  }, [listedRows, folders, asks])
  const named = useMemo(() => {
    if (multiMachine) {
      return new Set(rows.map((row) => row.key))
    }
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
  }, [multiMachine, narrowed, rows, listedRows, props.query])
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  const setFolded = useCallback((id: string, folded: boolean) => {
    setFolds((prev) => new Map(prev).set(id, folded))
  }, [])
  // Seed once per folder so a refresh cannot change the phone's disclosure state.
  let seeded: Map<string, boolean> | undefined
  for (const entry of arranged.entries) {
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
    <MobileHomeBotListRow
      key={row.key}
      row={row}
      state={botFaceState(row, props.askingBotIds)}
      ask={asks.get(row.key)}
      nameComputer={named.has(row.key)}
      showComputerPill={multiMachine}
      onOpen={props.onOpen}
    />
  )
  if (narrowed || multiMachine) {
    return rows.map((row) => botRow(row))
  }
  const { asking, entries } = arranged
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
      {entries.map((entry) => {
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
              folded={folded}
              t={t}
              onFoldChange={setFolded}
            />
            <FolderMembers items={items} onOpen={props.onOpen} />
          </Fragment>
        )
      })}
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
