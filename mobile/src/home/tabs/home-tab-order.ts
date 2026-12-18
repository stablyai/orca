import AsyncStorage from '@react-native-async-storage/async-storage'
import { useSyncExternalStore } from 'react'

/** Everything the owner can place after Feed, in the default order. */
export const HOME_DESTINATIONS = [
  'bots',
  'agents',
  'fleet',
  'usage',
  'activity',
  'automations',
  'tasks',
  'artifacts'
] as const
export type HomeDestinationId = (typeof HOME_DESTINATIONS)[number]

/** How many of them get their own slot in the bar; the rest open from More. */
export const HOME_BAR_SLOTS = 3

export const HOME_TAB_ORDER_KEY = 'orca:homeTabOrder:v1'

const isDestination = (value: unknown): value is HomeDestinationId =>
  HOME_DESTINATIONS.some((id) => id === value)

/** Unknown and repeated ids drop out; ones the saved order predates join the end, under More. */
export function decodeHomeTabOrder(raw: string | null): readonly HomeDestinationId[] {
  let parsed: unknown = null
  try {
    parsed = raw ? JSON.parse(raw) : null
  } catch {
    return HOME_DESTINATIONS
  }
  return Array.isArray(parsed)
    ? [...new Set([...parsed.filter(isDestination), ...HOME_DESTINATIONS])]
    : HOME_DESTINATIONS
}

/** Applies a reorder of the listed ids; ones not listed (Artifacts, when no computer has it) keep their place. */
export function withListedOrder(
  order: readonly HomeDestinationId[],
  listed: readonly HomeDestinationId[]
): HomeDestinationId[] {
  let at = 0
  return order.map((id) => (listed.includes(id) ? listed[at++]! : id))
}

export const isDefaultHomeTabOrder = (order: readonly HomeDestinationId[]): boolean =>
  order.every((id, index) => id === HOME_DESTINATIONS[index])

let current: readonly HomeDestinationId[] = HOME_DESTINATIONS
// A choice made while the saved one is still loading wins over the stale read.
let revision = 0
let saved = current
let writeChain: Promise<void> = Promise.resolve()
const listeners = new Set<() => void>()

function publish(next: readonly HomeDestinationId[]): void {
  current = next
  for (const listener of listeners) {
    listener()
  }
}

/** Takes the boot batch's read, so the bar's first frame already has the saved order. */
export function seedHomeTabOrder(read: Promise<string | null>): void {
  void read.then(
    (raw) => {
      if (revision === 0 && raw !== null) {
        saved = decodeHomeTabOrder(raw)
        publish(saved)
      }
    },
    () => undefined
  )
}

export function setHomeTabOrder(next: readonly HomeDestinationId[], onFailure: () => void): void {
  const change = ++revision
  publish(next)
  writeChain = writeChain.then(async () => {
    try {
      await AsyncStorage.setItem(HOME_TAB_ORDER_KEY, JSON.stringify(next))
      saved = next
    } catch {
      if (change === revision) {
        publish(saved)
        onFailure()
      }
    }
  })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const read = (): readonly HomeDestinationId[] => current

export function useHomeTabOrder(): readonly HomeDestinationId[] {
  return useSyncExternalStore(subscribe, read, read)
}
