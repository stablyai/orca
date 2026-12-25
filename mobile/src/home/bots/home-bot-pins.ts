import AsyncStorage from '@react-native-async-storage/async-storage'
import { useSyncExternalStore } from 'react'
import { createListenerSet } from '../../../../src/shared/collections/listener-set'
import { areStructurallyEqual } from '../../worktree/catalog/structural-equality'
import type { HomeComputerEntry } from './home-computer-record'

export const HOME_BOT_PINS_KEY = 'orca:homeBotPins:v1'

export type Pins = { keys: readonly string[]; folded: boolean }
type Computers = ReadonlyMap<string, string>
type Listed = ReadonlySet<string>
export type PinEdit = (pins: Pins) => Pins
export type HomeBotPlace = { position: number; count: number }
/** Where each listed pin stands among them, by its row's key or its folder's pin key, in order. */
export type HomeBotPlaces = ReadonlyMap<string, HomeBotPlace>

const EMPTY: Pins = { keys: [], folded: false }

// What storage holds; null until it is read, so a failed read is never taken for "no pins".
let saved: Pins | null = null
let shown = EMPTY
let pending: readonly PinEdit[] = []
let writeChain: Promise<unknown> = Promise.resolve()
const listeners = createListenerSet()

function decode(raw: string | null): Pins {
  try {
    const { keys, folded } = Object(JSON.parse(raw ?? '{}'))
    const valid = Array.isArray(keys) ? keys.filter((key) => typeof key === 'string') : []
    return { keys: [...new Set<string>(valid)], folded: folded === true }
  } catch {
    return EMPTY
  }
}

function publish(): void {
  const next = pending.reduce((pins, change) => change(pins), saved ?? EMPTY)
  // Replaying or saving an order that was already showing isn't a new order.
  const sameOrder = areStructurallyEqual(next.keys, shown.keys)
  if (sameOrder && next.folded === shown.folded) {
    return
  }
  shown = sameOrder ? { ...next, keys: shown.keys } : next
  listeners.notify()
}

/** Takes the boot batch's read; undefined when it failed, which the first edit reads again. */
export function seedHomeBotPins(read: Promise<string | null | undefined>): void {
  void read.then((raw) => {
    if (saved === null && raw !== undefined) {
      saved = decode(raw)
      publish()
    }
  })
}

/** Shows a change at once and saves it over what storage holds, so one that fails leaves no trace.
 *  Resolves with the saved pins it changed, or null when it failed. */
export function editHomeBotPins(
  computers: Computers,
  edit: PinEdit
): Promise<readonly string[] | null> {
  const change = (pins: Pins) => edit({ ...pins, keys: resolvedPins(pins.keys, computers) })
  pending = [...pending, change]
  publish()
  const write = writeChain.then(async () => {
    try {
      saved ??= decode(await AsyncStorage.getItem(HOME_BOT_PINS_KEY))
      const before = resolvedPins(saved.keys, computers)
      const next = change(saved)
      await AsyncStorage.setItem(HOME_BOT_PINS_KEY, JSON.stringify(next))
      saved = next
      return before
    } catch {
      return null
    } finally {
      pending = pending.filter((waiting) => waiting !== change)
      publish()
    }
  })
  writeChain = write
  return write
}

export const foldHomeBotPins = (folded: boolean): void =>
  void editHomeBotPins(new Map(), (pins) => ({ ...pins, folded }))

export const readHomeBotPins = (): Pins => shown
const readKeys = (): readonly string[] => shown.keys
export const useHomeBotPinState = () =>
  useSyncExternalStore(listeners.subscribe, readHomeBotPins, readHomeBotPins)
export const useHomeBotPinKeys = () => useSyncExternalStore(listeners.subscribe, readKeys, readKeys)

export const homeComputers = (routes: readonly HomeComputerEntry[]): Computers =>
  new Map(routes.map(({ key, installationId: id }) => [key, id ? `install:${id}` : key]))

/** Rows' and folders' keys start with their route: naming its computer instead keeps a pin when
 *  the phone reaches that computer another way, or first learns which one it is. */
export function resolvedPin(key: string, computers: Computers): string {
  const end = key.lastIndexOf('\n')
  const route = key.slice(0, end)
  return (computers.get(route) ?? route) + key.slice(end)
}

const resolvedPins = (keys: readonly string[], computers: Computers): string[] => [
  ...new Set(keys.map((key) => resolvedPin(key, computers)))
]

export function homeBotPlaces(
  pins: readonly string[],
  listed: Iterable<string>,
  computers: Computers
): HomeBotPlaces {
  if (pins.length === 0) {
    return new Map()
  }
  const listedAs = new Map(Array.from(listed, (key) => [resolvedPin(key, computers), key]))
  const order = resolvedPins(pins, computers).flatMap((pin) => listedAs.get(pin) ?? [])
  return new Map(order.map((key, at) => [key, { position: at + 1, count: order.length }]))
}

/** Adds a pin, opening the section when no other pin is listed in it. */
export function withPin(pins: Pins, key: string, listed: Listed, at = pins.keys.length): Pins {
  const keys = [...pins.keys.slice(0, at), key, ...pins.keys.slice(at)]
  const folded = pins.folded && pins.keys.some((pin) => listed.has(pin))
  return pins.keys.includes(key) ? pins : { keys, folded }
}

/** Trades places with the next listed pin; the ones that aren't listed keep their slots. */
export function withPinMoved(pins: Pins, key: string, by: number, listed: Listed): Pins {
  const order = pins.keys.filter((pin) => listed.has(pin))
  const other = order[order.indexOf(key) + by]
  if (!order.includes(key) || other === undefined) {
    return pins
  }
  const keys = pins.keys.map((pin) => (pin === key ? other : pin === other ? key : pin))
  return { ...pins, keys }
}
