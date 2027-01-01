// Which saved text a typed name or prompt started from, so a form can say when that one has changed since.
import { useState } from 'react'
import {
  decodeDeviceStoreValue,
  encodeDeviceStoreValue
} from '../device-store/device-store-value-codec'
import { draftTextHash, splitDraftRowKey } from '../drafts/durable-draft-rows'
import { readPageDeviceStore } from '../mobile-web-shell/bridge/page-storage/page-device-store'
import type { BotAutomationDraft } from './bot-automation-edit-draft'

type AutomationText = Pick<BotAutomationDraft, 'name' | 'prompt'>
const FIELDS = ['name', 'prompt'] as const
export type AutomationTextField = (typeof FIELDS)[number]
/** Per field, the hash of that saved text. */
export type TextStarts = Partial<Record<AutomationTextField, string>>

// As a save compares them.
const asSaved = (text: AutomationText, field: AutomationTextField) =>
  field === 'name' ? text.name.trim() : text.prompt

/** The starts once `text` stands over `saved`: text equal to the saved one starts from it, an unknown start stays
 *  unknown. */
export function textStarts(text: AutomationText, saved: AutomationText, starts: TextStarts) {
  const next = { ...starts }
  for (const field of FIELDS) {
    if (asSaved(text, field) === asSaved(saved, field)) {
      next[field] = draftTextHash(asSaved(saved, field))
    }
  }
  return FIELDS.every((field) => next[field] === starts[field]) ? starts : next
}

/** The starts of an open form's text; `saved` is the automation as last read. */
export function useTextStarts(
  text: AutomationText | null,
  saved: AutomationText | null,
  first: TextStarts | (() => TextStarts) = {}
) {
  const [starts, setStarts] = useState(first)
  const next = text && saved ? textStarts(text, saved, starts) : starts
  if (next !== starts) {
    setStarts(next)
  }
  return [next, setStarts] as const
}

/** Whether `text`, edited from `first`, would replace a saved text other than the one it started from. */
export const replacesOtherText = (
  field: AutomationTextField,
  text: AutomationText,
  first: AutomationText,
  saved: AutomationText,
  starts: TextStarts
): boolean =>
  starts[field] !== undefined &&
  asSaved(text, field) !== asSaved(first, field) &&
  starts[field] !== draftTextHash(asSaved(saved, field))

// Per draft row a mark `<field>:<hash of its typed text>:<start>` for each field, in the store's cache: a full
// phone evicts these before they cost a draft room.
const marks = new Map<string, string[]>()
// The marks that cache holds, once read.
const stored = new Map<string, string>()

/** Asked for before the draft row, the marks are there once it is; without them a form says nothing. */
export async function readTextStarts(key: string): Promise<void> {
  const { hostId, storeKey } = splitDraftRowKey(key)
  const read = await readPageDeviceStore(hostId)
    ?.read('cache', [storeKey])
    .catch(() => null)
  const raw = read?.status === 'ok' && read.values[0]
  const saved = raw && decodeDeviceStoreValue(raw)
  if (read?.status === 'ok') {
    stored.set(key, typeof saved === 'string' ? saved : '')
  }
  if (typeof saved === 'string') {
    marks.set(key, [...(marks.get(key) ?? []), ...saved.split(' ')])
  }
}

/** The start of each kept text, undefined where that is not known. */
export function keptTextStarts(key: string, kept: Partial<AutomationText>): TextStarts {
  const starts: TextStarts = {}
  for (const field of FIELDS) {
    if (kept[field] !== undefined) {
      const mark = `${field}:${draftTextHash(kept[field])}:`
      starts[field] = marks
        .get(key)
        ?.find((entry) => entry.startsWith(mark))
        ?.slice(mark.length)
    }
  }
  return starts
}

/** Marks each kept text with its start; where none is given it keeps the one it has. `unread`: the row may hold
 *  more text, so no other mark goes. */
export function markTextStarts(
  key: string,
  kept: Partial<AutomationText>,
  starts: TextStarts,
  unread = false
) {
  const known = keptTextStarts(key, kept)
  const next = FIELDS.flatMap((field) => {
    const start = starts[field] ?? known[field]
    return kept[field] !== undefined && start
      ? [`${field}:${draftTextHash(kept[field])}:${start}`]
      : []
  })
  marks.set(key, unread ? [...next, ...(stored.get(key)?.split(' ') ?? [])] : next)
}

/** For once the draft row has landed, so its marks never go first. `unchanged`: it already held this text, whose
 *  start may still be another. */
export function saveTextStarts(key: string, unchanged = false): void {
  const { hostId, storeKey } = splitDraftRowKey(key)
  const text = marks.get(key)?.join(' ') ?? ''
  if (unchanged && (stored.get(key) ?? text) === text) {
    return
  }
  void readPageDeviceStore(hostId)
    ?.write('cache', [{ key: storeKey, value: text ? encodeDeviceStoreValue(text) : null }])
    .then(({ written }) => written && stored.set(key, text))
    .catch(() => undefined)
}
