// The name and prompt typed for an agent's automation, kept while they are neither saved nor discarded.
import { readDurableDraftFields, updateDurableDraftField } from '../drafts/durable-draft-fields'
import { draftTextHash } from '../drafts/durable-draft-rows'
import type { MobileAutomation } from './automation-reply-schema'
import {
  botAutomationDraft,
  botAutomationUpdates,
  type BotAutomationDraft
} from './bot-automation-edit-draft'

type TypedText = Partial<Pick<BotAutomationDraft, 'name' | 'prompt'>>
const FIELDS = ['name', 'prompt'] as const
export type BotAutomationTextField = (typeof FIELDS)[number]

/** The row's field holding which stored text each typed one started from. */
export const STARTED_FROM = { name: 'nameFrom', prompt: 'promptFrom' } as const

export const storedTextHash = (saved: MobileAutomation, field: BotAutomationTextField) =>
  draftTextHash(field === 'name' ? saved.name.trim() : saved.prompt)

/** Keeps the typed fields as a save would send them; one it wouldn't send is dropped. */
export function keepBotAutomationText(key: string, saved: MobileAutomation, typed: TypedText) {
  const sends = botAutomationUpdates(saved, { ...botAutomationDraft(saved), ...typed }, 0)
  for (const field of FIELDS) {
    if (typed[field] !== undefined) {
      const kept = sends[field] ?? ''
      // An emptied field still started from that text.
      updateDurableDraftField(key, STARTED_FROM[field], (from) =>
        sends[field] === undefined ? '' : from || storedTextHash(saved, field)
      )
      updateDurableDraftField(key, field, kept)
    }
  }
}

/** The text to lay over `saved`, once loadDurableDraftFields has read it; `opening` on a form's first read. */
export function keptBotAutomationText(
  key: string,
  saved: MobileAutomation,
  opening: boolean
): TypedText {
  const row = readDurableDraftFields(key)
  const { name, prompt } = row
  const typed = { ...(name ? { name } : {}), ...(prompt ? { prompt } : {}) }
  for (const field of FIELDS) {
    // Left by a field that was emptied, or by an app version that doesn't know it. Only one that was read:
    // a clear on an unread row would drop the start of text that is read later.
    if (opening && !typed[field] && row[STARTED_FROM[field]]) {
      updateDurableDraftField(key, STARTED_FROM[field], '')
    }
  }
  keepBotAutomationText(key, saved, typed)
  return typed
}

/** Drops what a save sent, but not text typed since; everything without `sent`. */
export function forgetBotAutomationText(key: string, sent?: TypedText) {
  for (const field of FIELDS) {
    const text = readDurableDraftFields(key)[field] ?? ''
    const stays = sent !== undefined && text !== '' && text !== sent[field]
    updateDurableDraftField(key, STARTED_FROM[field], (from) =>
      !stays ? '' : sent[field] === undefined ? from : draftTextHash(sent[field])
    )
    updateDurableDraftField(key, field, stays ? text : '')
  }
}

const saves = new Map<string, Promise<void>>()

/** A form reopened while a save runs loads after it, so it never holds text already saved. */
export const runningBotAutomationSave = (key: string) => saves.get(key) ?? Promise.resolve()

// A reply that never comes must not keep the form loading; a request ends after 30 s.
const SAVE_WAIT_MS = 35_000

/** Marks a save as running until the returned function is called. */
export function startBotAutomationSave(key: string): () => void {
  let release = () => {}
  const running = new Promise<void>((resolve) => (release = resolve))
  const end = () => {
    clearTimeout(limit)
    if (saves.get(key) === running) {
      saves.delete(key)
    }
    release()
  }
  const limit = setTimeout(end, SAVE_WAIT_MS)
  saves.set(key, running)
  return end
}
