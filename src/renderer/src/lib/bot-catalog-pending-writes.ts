// Per-bot pending write queue for optimistic `updateBot` calls.
// Tracks field-level effects with monotonic sequence numbers so out-of-order responses never
// overwrite newer confirmed writes, failed writes never revert unrelated fields published by
// other paths (e.g. `shares`), and throwing updates never poison the queue.
import type { Bot } from '#shared/bot-types'
import { applyBotUpdates, type BotUpdateParams } from '#shared/rpc-contract/bots-params'
import type { BotRef } from './bot-hosts'

type FieldState = {
  present: boolean
  value: unknown
}

type ConfirmedFieldState = FieldState & {
  seq: number
}

type PendingBotWrite = {
  token: symbol
  seq: number
  effect: Map<string, FieldState>
}

type PendingBotWritesEntry = {
  nextSeq: number
  confirmed: Map<string, ConfirmedFieldState>
  pending: PendingBotWrite[]
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const pendingBotWrites = new Map<string, PendingBotWritesEntry>()

function pendingBotWriteKey(target: BotRef): string {
  return `${target.hostId}\u0000${target.id}`
}

function readField(record: Record<string, unknown>, key: string): FieldState {
  return Object.hasOwn(record, key)
    ? { present: true, value: record[key] }
    : { present: false, value: undefined }
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true
  }
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) {
    return false
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((v, i) => sameValue(v, b[i]))
    )
  }
  const aEntries = Object.entries(a)
  const bMap = new Map(Object.entries(b))
  if (aEntries.length !== bMap.size) {
    return false
  }
  return aEntries.every(([k, v]) => bMap.has(k) && sameValue(v, bMap.get(k)))
}

function computeFieldEffect(
  beforeRec: Record<string, unknown>,
  afterRec: Record<string, unknown>
): Map<string, FieldState> {
  const keys = new Set([...Object.keys(beforeRec), ...Object.keys(afterRec)])
  const effect = new Map<string, FieldState>()
  for (const key of keys) {
    if (FORBIDDEN_KEYS.has(key)) {
      continue
    }
    const prev = readField(beforeRec, key)
    const next = readField(afterRec, key)
    if (prev.present !== next.present || !sameValue(prev.value, next.value)) {
      effect.set(key, next)
    }
  }
  return effect
}

function projectBot(current: Bot, entry: PendingBotWritesEntry): Bot {
  const entries: [string, unknown][] = []
  for (const [key, value] of Object.entries(current)) {
    if (FORBIDDEN_KEYS.has(key) || entry.confirmed.has(key)) {
      continue
    }
    entries.push([key, value])
  }
  for (const [field, confirmedState] of entry.confirmed) {
    let winnerSeq = confirmedState.seq
    let winner: FieldState = confirmedState
    for (const write of entry.pending) {
      const state = write.effect.get(field)
      if (state && write.seq > winnerSeq) {
        winnerSeq = write.seq
        winner = state
      }
    }
    if (winner.present) {
      entries.push([field, winner.value])
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every entry comes from `current` (untracked fields) or `applyBotUpdates` snapshots (tracked fields), preserving a valid `Bot` shape.
  return Object.fromEntries(entries) as Bot
}

/**
 * Computes the field-level diff first (so a throwing `applyBotUpdates` leaves the queue untouched),
 * records it in the bot's pending queue, and returns the projected optimistic `Bot`.
 * Returns `null` when `updates` changes no tracked fields.
 */
export function beginPendingBotWrite(
  target: BotRef,
  currentBot: Bot,
  updates: BotUpdateParams['updates']
): { token: symbol; next: Bot } | null {
  const after = applyBotUpdates(currentBot, updates)
  const beforeRec: Record<string, unknown> = { ...currentBot }
  const afterRec: Record<string, unknown> = { ...after }
  const effect = computeFieldEffect(beforeRec, afterRec)
  if (effect.size === 0) {
    return null
  }
  const key = pendingBotWriteKey(target)
  let entry = pendingBotWrites.get(key)
  if (!entry) {
    entry = { nextSeq: 0, confirmed: new Map(), pending: [] }
    pendingBotWrites.set(key, entry)
  }
  for (const field of effect.keys()) {
    if (!entry.confirmed.has(field)) {
      entry.confirmed.set(field, { seq: 0, ...readField(beforeRec, field) })
    }
  }
  const seq = ++entry.nextSeq
  const token = Symbol('bot-update')
  entry.pending.push({ token, seq, effect })
  return { token, next: projectBot(currentBot, entry) }
}

/**
 * Settles a pending write. On success, advances `confirmed` for fields where this write's `seq`
 * is newer than the last confirmed `seq`. On failure, drops the write and projects the rollback
 * onto `currentBot` while preserving unrelated fields published by other paths.
 */
export function settlePendingBotWrite(
  target: BotRef,
  token: symbol,
  ok: boolean,
  currentBot: Bot | undefined
): Bot | null {
  const key = pendingBotWriteKey(target)
  const entry = pendingBotWrites.get(key)
  if (!entry) {
    return null
  }
  const index = entry.pending.findIndex((write) => write.token === token)
  if (index === -1) {
    return null
  }
  const [settled] = entry.pending.splice(index, 1)
  if (ok) {
    for (const [field, state] of settled.effect) {
      const prev = entry.confirmed.get(field)
      if (!prev || settled.seq > prev.seq) {
        entry.confirmed.set(field, { seq: settled.seq, ...state })
      }
    }
  }
  const projected = !ok && currentBot ? projectBot(currentBot, entry) : null
  if (entry.pending.length === 0) {
    pendingBotWrites.delete(key)
  }
  return projected
}
