import { useSyncExternalStore } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useShellStorage } from '../../platform/shell-storage/shell-storage'
import { persistMirrored } from '../../storage/mirrored-storage-keys'
import { BACK_SWITCHER_LONG_PRESS_MS } from './back-switcher-geometry'

export const BACK_SWITCHER_HOLD_DELAY_KEY = 'orca:duoRailBackHoldMs'

export const BACK_SWITCHER_HOLD_DELAY_OPTIONS = ['off', '250', '500', '750', '1000'] as const
export type BackSwitcherHoldDelayOption = (typeof BACK_SWITCHER_HOLD_DELAY_OPTIONS)[number]

export const DEFAULT_BACK_SWITCHER_HOLD_DELAY: BackSwitcherHoldDelayOption = '500'

export function normalizeBackSwitcherHoldDelay(
  raw: string | null | undefined
): BackSwitcherHoldDelayOption {
  if (raw === 'off' || raw === '0') {
    return 'off'
  }
  if (raw === '250' || raw === '500' || raw === '750' || raw === '1000') {
    return raw
  }
  return DEFAULT_BACK_SWITCHER_HOLD_DELAY
}

export function backSwitcherHoldDelayToMs(option: BackSwitcherHoldDelayOption): number {
  if (option === 'off') {
    return 0
  }
  const parsed = Number(option)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : BACK_SWITCHER_LONG_PRESS_MS
}

let current: BackSwitcherHoldDelayOption = DEFAULT_BACK_SWITCHER_HOLD_DELAY
let revision = 0
let writeChain: Promise<void> = Promise.resolve()
const listeners = new Set<() => void>()

function publish(next: BackSwitcherHoldDelayOption): void {
  if (next === current) {
    return
  }
  current = next
  for (const listener of listeners) {
    listener()
  }
}

async function reload(): Promise<void> {
  const loadRevision = revision
  await writeChain
  let raw: string | null
  try {
    raw = await AsyncStorage.getItem(BACK_SWITCHER_HOLD_DELAY_KEY)
  } catch {
    return
  }
  if (revision === loadRevision) {
    publish(normalizeBackSwitcherHoldDelay(raw))
  }
}

void reload()

export function setBackSwitcherHoldDelay(option: BackSwitcherHoldDelayOption): void {
  revision += 1
  publish(option)
  writeChain = writeChain
    .then(() => persistMirrored(BACK_SWITCHER_HOLD_DELAY_KEY, option))
    .catch((error: unknown) => console.warn('Back switcher hold delay could not be saved', error))
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    void reload()
  }
  return () => {
    listeners.delete(listener)
  }
}

const read = (): BackSwitcherHoldDelayOption => current

/** Configured hold duration before the Duo rail Back button opens the chat quick-switcher. */
export function useBackSwitcherHoldDelay(): BackSwitcherHoldDelayOption {
  const shellStorage = useShellStorage()
  const saved = useSyncExternalStore(subscribe, read, read)
  return shellStorage === null
    ? saved
    : normalizeBackSwitcherHoldDelay(shellStorage[BACK_SWITCHER_HOLD_DELAY_KEY])
}

/** Hold duration in milliseconds, or 0 when the back-button quick-switcher is disabled. */
export function useBackSwitcherHoldDelayMs(): number {
  return backSwitcherHoldDelayToMs(useBackSwitcherHoldDelay())
}
