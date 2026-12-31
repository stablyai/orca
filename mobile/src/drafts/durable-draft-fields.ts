import { useCallback, useSyncExternalStore, type SetStateAction } from 'react'
import * as z from 'zod'
import { hostDraftBackend } from './host-draft-backend'
import {
  durableDraftRow,
  fitsDeviceStore,
  pageDraftRowBackend,
  type DurableDraftRow
} from './durable-draft-rows'

// A row's typed text fields; an empty field is left out, and a row with none is removed.
type DraftFields = Readonly<Record<string, string>>

/** Names a field the store leaves out when the row is too big with it, so the typed text still fits. */
export const spareDraftField = (name: string): string => `~${name}`

const withoutSpareFields = (fields: DraftFields): DraftFields =>
  Object.fromEntries(Object.entries(fields).filter(([name]) => !name.startsWith('~')))

const savedFieldsSchema = z.record(z.string(), z.string())

type Slot = {
  fields: DraftFields
  // Fields set on this page, cleared ones included; a read that lands later never overwrites them.
  touched: Set<string>
  // The shortest JSON length found over the store's cap: longer text is not encoded again on every save.
  overCap: number
  listeners: Set<() => void>
  row: DurableDraftRow
}

// The page's copy of each row, so a form that closes and reopens shows its text without a read.
const slots = new Map<string, Slot>()

function notify(slot: Slot): void {
  for (const listener of slot.listeners) {
    listener()
  }
}

function slotFor(key: string, hostId?: string): Slot {
  const existing = slots.get(key)
  if (existing) {
    return existing
  }
  const slot: Slot = {
    fields: {},
    touched: new Set(),
    overCap: Infinity,
    listeners: new Set(),
    row: durableDraftRow(key, {
      backend: () => (hostId ? hostDraftBackend(key) : pageDraftRowBackend(key)),
      // Text too big for the store stays in memory and removes the row, so an older, smaller draft can't come back.
      snapshot: () => {
        if (Object.keys(slot.fields).length === 0) {
          return null
        }
        const length = JSON.stringify(slot.fields).length
        if (length >= slot.overCap) {
          return null
        }
        const fitting = [slot.fields, withoutSpareFields(slot.fields)].find(fitsDeviceStore)
        if (fitting) {
          return fitting
        }
        slot.overCap = length
        return null
      },
      restore: (saved) => {
        const parsed = savedFieldsSchema.safeParse(saved)
        if (!parsed.success) {
          return
        }
        // Text typed or cleared before the read landed wins over the saved copy.
        const restored = Object.entries(parsed.data).filter(
          ([field, text]) => text && !slot.touched.has(field)
        )
        if (restored.length === 0) {
          return
        }
        slot.fields = { ...Object.fromEntries(restored), ...slot.fields }
        notify(slot)
      },
      adopt: (saved, before) => {
        const theirs = savedFieldsSchema.safeParse(saved).data ?? {}
        const was = savedFieldsSchema.safeParse(before).data ?? {}
        const live = slot.fields
        slot.fields = Object.fromEntries([
          ...Object.entries(theirs).filter(([name]) => live[name] === was[name]),
          ...Object.entries(live).filter(([name, text]) => text !== was[name])
        ])
        notify(slot)
      }
    })
  }
  slots.set(key, slot)
  return slot
}

// Native Home and web launchers share a row. Another screen may have sent or edited it.
function openSlot(key: string, hostId?: string): Slot {
  const slot = slotFor(key, hostId)
  if (
    hostId &&
    !slot.listeners.size &&
    (slot.overCap === Infinity || JSON.stringify(slot.fields).length < slot.overCap) &&
    slot.row.refreshIfIdle()
  ) {
    slot.fields = {}
    slot.touched.clear()
    slot.overCap = Infinity
  }
  return slot
}

/** A still-loading or unreadable row must not be treated as an empty draft. */
export async function loadDurableDraftFields(
  key: string,
  hostId?: string,
  mode?: 'retry'
): Promise<boolean> {
  const { row } = openSlot(key, hostId)
  await row.load(mode)
  return row.state() === 'loaded'
}

/** Immutable snapshot after loadDurableDraftFields, without marking any field as edited. */
export function readDurableDraftFields(key: string): DraftFields {
  return slots.get(key)?.fields ?? {}
}

/** Whether the row has been read, without waiting for its writes. */
export function isDurableDraftLoaded(key: string): boolean {
  return slots.get(key)?.row.state() === 'loaded'
}

// Join the row's write queue before sending a mutation that its saved fields must identify.
export function flushDurableDraftFields(key: string): Promise<void> {
  const { row } = slotFor(key)
  row.save('immediate')
  return row.load()
}

export async function persistDurableDraftFields(
  key: string,
  optionalFields: readonly string[] = []
): Promise<boolean> {
  const slot = slotFor(key)
  const fields = slot.fields
  await flushDurableDraftFields(key)
  const names = Object.keys(fields)
  return slot.row.persisted(
    names.length ? fields : null,
    names.every((name) => optionalFields.includes(name))
  )
}

/** Sets one field of a row, wherever it is shown; a send that settles after its form closed clears its own row. */
export function updateDurableDraftField(
  key: string,
  field: string,
  update: SetStateAction<string>,
  hostId?: string
): void {
  const slot = slotFor(key, hostId)
  const current = slot.fields[field] ?? ''
  const next = typeof update === 'function' ? update(current) : update
  // Even an unchanged value is the user's choice: a read still pending must not overwrite it.
  slot.touched.add(field)
  if (next === current) {
    // A clear on a row the page couldn't read yet still removes what the store holds, so sent text can't come back.
    if (!next && Object.keys(slot.fields).length === 0) {
      slot.row.save('immediate')
    }
    return
  }
  const rest = Object.fromEntries(Object.entries(slot.fields).filter(([name]) => name !== field))
  slot.fields = next ? { ...rest, [field]: next } : rest
  notify(slot)
  // A cleared field is written at once, so sent text can't come back even when another field stays.
  slot.row.save(next ? 'deferred' : 'immediate')
}

/** Reads the row once per page; a read the store dropped is retried by the next form that opens the row. */
export function subscribeDurableDraftFields(
  key: string,
  onChange: () => void,
  hostId?: string
): () => void {
  const slot = openSlot(key, hostId)
  slot.listeners.add(onChange)
  void slot.row.load()
  return () => {
    slot.listeners.delete(onChange)
  }
}

/**
 * One typed field kept in a draft row: it survives the form closing and the page being killed, and
 * comes back only into a field still empty. A null key (nothing to type into) holds nothing.
 */
export function useDurableDraftField(
  key: string | null,
  field: string,
  hostId?: string
): readonly [string, (update: SetStateAction<string>) => void] {
  const subscribe = useCallback(
    (onChange: () => void) => (key ? subscribeDurableDraftFields(key, onChange, hostId) : () => {}),
    [key, hostId]
  )
  const read = () => (key ? (slots.get(key)?.fields[field] ?? '') : '')
  const value = useSyncExternalStore(subscribe, read, read)
  // Bound to this key, so a send that settles after the user moved on clears the row it came from.
  const setValue = useCallback(
    (update: SetStateAction<string>) => {
      if (key) {
        updateDurableDraftField(key, field, update, hostId)
      }
    },
    [field, key, hostId]
  )
  return [value, setValue] as const
}
