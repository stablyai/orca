import { useCallback, useEffect, useMemo, useState } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import {
  HOME_BOTS_SORT_MODES,
  orderHomeBotRows,
  type HomeBotsSortMode
} from './home-bot-desktop-order'
import type { HomeBots } from './home-bot-rows'

export const DEFAULT_HOME_BOTS_SORT_MODE: HomeBotsSortMode = 'recent'

const STORAGE_KEY = 'orca:homeBotsSortMode'

/** A saved mode this phone doesn't know reads as the default. */
export function parseHomeBotsSortMode(raw: unknown): HomeBotsSortMode {
  return HOME_BOTS_SORT_MODES.find((mode) => mode === raw) ?? DEFAULT_HOME_BOTS_SORT_MODE
}

/** Home's bots in the chosen order, kept on this phone; the desktop's Bot options never change it. */
export function useHomeBotsOrder(bots: HomeBots): {
  rows: HomeBots['rows']
  sortMode: HomeBotsSortMode
  setSortMode: (mode: HomeBotsSortMode) => void
} {
  const [sortMode, setMode] = useState<HomeBotsSortMode>(DEFAULT_HOME_BOTS_SORT_MODE)
  useEffect(() => {
    let live = true
    AsyncStorage.getItem(STORAGE_KEY)
      .then((raw) => {
        if (live) {
          setMode(parseHomeBotsSortMode(raw))
        }
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])
  const setSortMode = useCallback((next: HomeBotsSortMode) => {
    setMode(next)
    AsyncStorage.setItem(STORAGE_KEY, next).catch(() => {})
  }, [])
  const rows = useMemo(
    () =>
      orderHomeBotRows(
        bots.rows,
        sortMode,
        Array.from(bots.computers, (c) => c.key),
        (key) => bots.sortByByComputer[key]
      ),
    [bots.rows, bots.computers, bots.sortByByComputer, sortMode]
  )
  return { rows, sortMode, setSortMode }
}
