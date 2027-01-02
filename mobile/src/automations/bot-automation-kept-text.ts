// The name and prompt typed for an agent's automation, kept while they are neither saved nor discarded.
import {
  loadDurableDraftFields,
  onDurableDraftFieldsSaved,
  readDurableDraftFields,
  updateDurableDraftField
} from '../drafts/durable-draft-fields'
import type { MobileAutomation } from './automation-reply-schema'
import {
  keptTextStarts,
  markTextStarts,
  readTextStarts,
  saveTextStarts,
  type TextStarts
} from './automation-text-starts'
import {
  botAutomationDraft,
  botAutomationUpdates,
  type BotAutomationDraft
} from './bot-automation-edit-draft'

type TypedText = Partial<Pick<BotAutomationDraft, 'name' | 'prompt'>>
const FIELDS = ['name', 'prompt'] as const

/** Reads the kept text, and what it started from. */
export function loadBotAutomationText(key: string): Promise<boolean> {
  onDurableDraftFieldsSaved(key, (unchanged) => saveTextStarts(key, unchanged))
  void readTextStarts(key)
  return loadDurableDraftFields(key)
}

/** Keeps the typed fields as a save would send them; one it wouldn't send is dropped. */
export function keepBotAutomationText(
  key: string,
  saved: MobileAutomation,
  typed: TypedText,
  starts: TextStarts
) {
  const sends = botAutomationUpdates(saved, { ...botAutomationDraft(saved), ...typed }, 0)
  for (const field of FIELDS) {
    if (typed[field] !== undefined) {
      updateDurableDraftField(key, field, sends[field] ?? '')
    }
  }
  markTextStarts(key, readDurableDraftFields(key), starts)
}

/** The text to lay over `saved` and its starts, once loadBotAutomationText has read them. */
export function keptBotAutomationText(key: string, saved: MobileAutomation) {
  const { name, prompt } = readDurableDraftFields(key)
  const typed = { ...(name ? { name } : {}), ...(prompt ? { prompt } : {}) }
  const starts = keptTextStarts(key, typed)
  keepBotAutomationText(key, saved, typed, starts)
  return { typed, starts }
}

/** Drops what a save sent, but not text typed since; everything without `sent`. */
export function forgetBotAutomationText(key: string, sent?: TypedText) {
  for (const field of FIELDS) {
    // Touching a field that wasn't sent would drop its stored text where that is still unread.
    if (!sent || sent[field] !== undefined) {
      updateDurableDraftField(key, field, (text) => (sent && text !== sent[field] ? text : ''))
    }
  }
  markTextStarts(key, readDurableDraftFields(key), {})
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
