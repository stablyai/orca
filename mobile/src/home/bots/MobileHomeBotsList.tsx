import { memo, useCallback, useMemo, useState, type ComponentProps } from 'react'
import { Text, View } from 'react-native'
import { arrangeByFolders } from '../../../../src/shared/bots/folders/bot-folder-mirror'
import { botSearchTextMatcher } from '../../../../src/shared/bots/sidebar/bot-sidebar-search'
import { Presence } from '../../components/motion/AutoHeight'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { type ListOrderHold, useHeldListOrder } from '../tabs/use-list-order-hold'
import type { HomeBotFolder } from './home-bot-folders'
import type { HomeBotPlaces } from './home-bot-pins'
import type { HomeBotRow } from './home-bot-rows'
import { botFaceState } from './MobileHomeBotFace'
import { MobileHomeBotFolderRow } from './MobileHomeBotFolderRow'
import {
  FOLDER_PANEL_INSET,
  FOLDER_TEXT_INSET,
  MobileHomeBotListRow,
  type HomeBotAskLine
} from './MobileHomeBotListRow'
import { sameNameKeys } from './MobileHomeBotRow'
import type { HomeBotPinHandlers } from './use-home-bot-pins'

type ListedFolder = HomeBotFolder & { rows: HomeBotRow[]; elsewhere: string[]; title: string }
type Entry = { kind: 'bot'; row: HomeBotRow } | { kind: 'folder'; folder: ListedFolder }

const botRowKey = (row: HomeBotRow) => row.key
const entryKey = (entry: Entry) => (entry.kind === 'bot' ? entry.row.key : entry.folder.id)
const entryPinKey = (entry: Entry) => (entry.kind === 'bot' ? entry.row.key : entry.folder.pinKey)

/**
 * The Bots tab's list, as desktop's Bots section: one list with no headings, in the order each computer
 * keeps. What you pinned on this phone comes first, then the desktop's folders, closed until opened,
 * then the rest. A count says what waits on you. A search or filter lists its matches without folders.
 */
export const MobileHomeBotsList = memo(function MobileHomeBotsList(props: {
  rows: readonly HomeBotRow[]
  listedRows: readonly HomeBotRow[]
  folders: readonly HomeBotFolder[]
  titles: ReadonlyMap<string, string>
  places: HomeBotPlaces
  onPin: HomeBotPinHandlers
  query: string
  narrowed: boolean
  /** What each asking bot waits for, by row key. */
  asks: ReadonlyMap<string, HomeBotAskLine>
  askingBotIds: ReadonlySet<string>
  holdOrder: ListOrderHold
  onOpen: (row: HomeBotRow, paneKey?: string) => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const { rows, listedRows, folders, asks, askingBotIds, narrowed, titles, places, onPin } = props
  const arranged = useMemo((): Entry[] => {
    const pinnedRows = listedRows.filter((row) => places.has(row.key))
    const { loose, folders: filed } = arrangeByFolders(
      listedRows.filter((row) => !places.has(row.key)),
      { folders: [...folders] },
      botRowKey
    )
    const foldersById = new Map(folders.map((folder) => [folder.id, folder]))
    for (const folder of folders) {
      // A pinned folder keeps its place even when all its bots are pinned on their own.
      if (places.has(folder.pinKey) && folder.keys.every((key) => places.has(key))) {
        filed.push({ ...folder, rows: [] })
      }
    }
    const names = new Map<string, number>()
    for (const { name } of filed) {
      names.set(name, (names.get(name) ?? 0) + 1)
    }
    const entries: Entry[] = [
      ...pinnedRows.map((row): Entry => ({ kind: 'bot', row })),
      ...filed.map((folder): Entry => {
        const source = foldersById.get(folder.id)
        const hostLabel = source?.hostLabel ?? ''
        return {
          kind: 'folder',
          folder: {
            ...folder,
            keys: source?.keys ?? [],
            pinKey: source?.pinKey ?? '',
            elsewhere: (source?.keys ?? [])
              .filter((key) => places.has(key))
              .map((key) => titles.get(key) ?? ''),
            hostLabel,
            // Two desktops' folders with one name say whose each is.
            title:
              (names.get(folder.name) ?? 0) > 1 && hostLabel
                ? `${folder.name} · ${hostLabel}`
                : folder.name
          }
        }
      }),
      ...loose.map((row): Entry => ({ kind: 'bot', row }))
    ]
    const placeOf = (entry: Entry) => places.get(entryPinKey(entry))?.position ?? Infinity
    return places.size === 0
      ? entries
      : [
          ...entries
            .filter((entry) => placeOf(entry) !== Infinity)
            .sort((a, b) => placeOf(a) - placeOf(b)),
          ...entries.filter((entry) => placeOf(entry) === Infinity)
        ]
  }, [listedRows, folders, titles, places])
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
  const { holdOrder } = props
  const matches = useHeldListOrder(rows, botRowKey, narrowed ? holdOrder : null)
  const entries = useHeldListOrder(arranged, entryKey, narrowed ? null : holdOrder)
  // Closed until opened here, however desktop has them: a phone shows few rows at once.
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  const setFolded = useCallback((id: string, folded: boolean) => {
    setFolds((prev) => new Map(prev).set(id, folded))
  }, [])
  const itemOf = (row: HomeBotRow): BotItemProps => {
    const state = botFaceState(row, askingBotIds)
    const ask = asks.get(row.key)
    return {
      row,
      state,
      ask,
      // Asks not read yet still count as the bot's computer counts them.
      waiting: ask ? 1 + ask.more : state === 'ask' ? Math.max(1, row.needsYou) : 0,
      nameComputer: named.has(row.key)
    }
  }
  const botRow = (row: HomeBotRow) => (
    <MobileHomeBotListRow
      key={row.key}
      {...itemOf(row)}
      place={places.get(row.key)}
      onPin={onPin}
      onOpen={props.onOpen}
    />
  )
  if (narrowed) {
    return matches.map(botRow)
  }
  const elsewhereLine = (names: readonly string[]) =>
    t('home.bots.listedElsewhere', 'Listed separately: {{names}}', { names: names.join(', ') })
  return entries.map((entry) => {
    if (entry.kind === 'bot') {
      return botRow(entry.row)
    }
    const { folder } = entry
    const folded = folds.get(folder.id) ?? true
    const items = folder.rows.map(itemOf)
    return (
      <View key={folder.id} style={[styles.folder, !folded && styles.folderOpen]}>
        <MobileHomeBotFolderRow
          name={folder.title}
          icon={folder.icon}
          color={folder.color}
          id={folder.id}
          unread={folded && folder.rows.some((row) => row.unread)}
          waiting={items.reduce((sum, { waiting }) => sum + waiting, 0)}
          size={folder.keys.length}
          hasGroup={folder.keys.some((key) => key.includes('\ngroup:'))}
          pinKey={folder.pinKey}
          place={places.get(folder.pinKey)}
          onPin={onPin}
          folded={folded}
          t={t}
          onFoldChange={setFolded}
        />
        <Presence>
          {folded
            ? null
            : items.map((item) => (
                <MobileHomeBotListRow
                  key={item.row.key}
                  {...item}
                  inFolder
                  onPin={onPin}
                  onOpen={props.onOpen}
                />
              ))}
        </Presence>
        <Presence>
          {!folded && folder.elsewhere.length > 0 ? (
            <Text accessibilityLabel={elsewhereLine(folder.elsewhere)} style={styles.elsewhere}>
              {elsewhereLine(folder.elsewhere.slice(0, 3))}
              {folder.elsewhere.length > 3 ? ` +${folder.elsewhere.length - 3}` : null}
            </Text>
          ) : null}
        </Presence>
      </View>
    )
  })
})

type BotItemProps = Pick<
  ComponentProps<typeof MobileHomeBotListRow>,
  'row' | 'state' | 'ask' | 'waiting' | 'nameComputer'
>

const stylesSheet = themedStyleSheet((colors) => ({
  folder: {
    marginHorizontal: FOLDER_PANEL_INSET,
    borderRadius: radii.surface,
    overflow: 'hidden'
  },
  // Lifts off the page in both schemes; bgPanel barely does in light.
  folderOpen: { marginVertical: spacing.xs, backgroundColor: colors.composerSurface },
  elsewhere: {
    ...type.rowSubtitle,
    color: colors.textMuted,
    paddingLeft: FOLDER_TEXT_INSET,
    paddingRight: spacing.sm,
    paddingBottom: spacing.md
  }
}))
