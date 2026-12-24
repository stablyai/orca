import { useEffect, useMemo, useRef } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useSerializedStoredState } from '../../storage/use-serialized-stored-state'
import {
  HOME_BOTS_SORT_MODES,
  orderHomeBotRows,
  type HomeBotsSortMode
} from './home-bot-desktop-order'
import { homeBotFolders, homeBotRoots, type HomeBotFolder } from './home-bot-folders'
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

/** The previous value while its signature holds, so a refresh that changes nothing keeps the same object. */
function useStableBy<T>(value: T, signature: string): T {
  const kept = useRef({ signature, value })
  if (kept.current.signature !== signature) {
    kept.current = { signature, value }
  }
  return kept.current.value
}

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
    saveHomeBotsSortMode
  )
  const { refresh, persist, value: sortMode } = stored
  useEffect(() => refresh(), [refresh])
  const { folderSource } = bots
  const foldersNow = useMemo(() => homeBotFolders(folderSource), [folderSource])
  const rootsNow = useMemo(() => homeBotRoots(folderSource), [folderSource])
  const folders = useStableBy(foldersNow, JSON.stringify(foldersNow))
  const roots = useStableBy(rootsNow, JSON.stringify([...rootsNow]))
  const computers = useStableBy(
    bots.computers.map((computer) => computer.pairedHostId),
    bots.computers.map((computer) => computer.pairedHostId).join('\n')
  )
  const sortByByComputer = useStableBy(bots.sortByByComputer, JSON.stringify(bots.sortByByComputer))
  const prior = useRef<readonly HomeBotRow[]>([])
  const rows = useMemo(() => {
    const next = orderHomeBotRows(bots.rows, sortMode, {
      computers,
      folders,
      roots,
      sortByOf: (id) => sortByByComputer[id]
    })
    return reuseUnchangedHomeBotRows(prior.current, next)
  }, [bots.rows, sortMode, computers, folders, roots, sortByByComputer])
  useEffect(() => {
    prior.current = rows
  }, [rows])
  return { rows, folders, sortMode, setSortMode: persist }
}
