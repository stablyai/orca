import { useCallback, useEffect, useMemo, useRef } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useKeptByKey } from '../../hooks/use-kept-by-key'
import {
  useSerializedStoredState,
  type StoredWriteQueue
} from '../../storage/use-serialized-stored-state'
import {
  HOME_BOTS_SORT_MODES,
  homeBotComputerIds,
  orderHomeBotRows,
  type HomeBotsSortMode
} from './home-bot-desktop-order'
import {
  homeBotDesktops,
  homeBotFolders,
  homeBotRoots,
  type HomeBotFolder
} from './home-bot-folders'
import type { HomeBotRow, HomeBots } from './home-bot-rows'
import { reuseUnchangedHomeBotRows } from './home-bot-row-stability'

export const DEFAULT_HOME_BOTS_SORT_MODE: HomeBotsSortMode = 'recent'

const STORAGE_KEY = 'orca:homeBotsSortMode'

/** A saved mode this phone doesn't know reads as the default. */
export function parseHomeBotsSortMode(raw: unknown): HomeBotsSortMode {
  return HOME_BOTS_SORT_MODES.find((mode) => mode === raw) ?? DEFAULT_HOME_BOTS_SORT_MODE
}

const loadHomeBotsSortMode = () =>
  AsyncStorage.getItem(STORAGE_KEY)
    .then(parseHomeBotsSortMode)
    .catch(() => DEFAULT_HOME_BOTS_SORT_MODE)
const saveHomeBotsSortMode = (mode: HomeBotsSortMode) => AsyncStorage.setItem(STORAGE_KEY, mode)

// Shared by every mount, so a remount waits for a save still in flight before it reads.
const sortModeWriteQueue: StoredWriteQueue<HomeBotsSortMode> = {}

/** Home's bots in the chosen order, kept on this phone; the desktop's Bot options never change it. */
export function useHomeBotsOrder(bots: HomeBots): {
  rows: readonly HomeBotRow[]
  folders: readonly HomeBotFolder[]
  sortMode: HomeBotsSortMode
  setSortMode: (mode: HomeBotsSortMode) => void
} {
  const stored = useSerializedStoredState(
    DEFAULT_HOME_BOTS_SORT_MODE,
    loadHomeBotsSortMode,
    saveHomeBotsSortMode,
    sortModeWriteQueue
  )
  const { refresh, persist, setValue, value: sortMode } = stored
  useEffect(() => refresh(), [refresh])
  const setSortMode = useCallback(
    (mode: HomeBotsSortMode) => {
      setValue(mode)
      persist(mode)
    },
    [setValue, persist]
  )
  const { folderSource, sortByByComputer } = bots
  const foldersNow = useMemo(() => homeBotFolders(folderSource), [folderSource])
  const rootsNow = useMemo(() => homeBotRoots(folderSource), [folderSource])
  const desktopOf = useMemo(() => homeBotDesktops(folderSource), [folderSource])
  const computerIds = useMemo(() => homeBotComputerIds(folderSource), [folderSource])
  const foldersKey = useMemo(() => JSON.stringify(foldersNow), [foldersNow])
  const rootsKey = useMemo(() => JSON.stringify([...rootsNow]), [rootsNow])
  const computersKey = useMemo(() => computerIds.join('\n'), [computerIds])
  const sortByKey = useMemo(() => JSON.stringify(sortByByComputer), [sortByByComputer])
  const folders = useKeptByKey(foldersKey, foldersNow)
  const roots = useKeptByKey(rootsKey, rootsNow)
  const keptComputers = useKeptByKey(computersKey, computerIds)
  const keptSortBy = useKeptByKey(sortByKey, sortByByComputer)
  const prior = useRef<readonly HomeBotRow[]>([])
  const rows = useMemo(() => {
    const next = orderHomeBotRows(bots.rows, sortMode, {
      computers: keptComputers,
      folders,
      roots,
      desktopOf,
      sortByOf: (id) => keptSortBy[id]
    })
    return reuseUnchangedHomeBotRows(prior.current, next)
  }, [bots.rows, sortMode, keptComputers, folders, roots, desktopOf, keptSortBy])
  useEffect(() => {
    prior.current = rows
  }, [rows])
  return { rows, folders, sortMode, setSortMode }
}
