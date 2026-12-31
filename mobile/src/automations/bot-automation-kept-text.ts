// The name and prompt typed for an agent's automation, kept while they are neither saved nor discarded.
import { useState } from 'react'
import {
  readDurableDraftFields,
  spareDraftField,
  updateDurableDraftField
} from '../drafts/durable-draft-fields'
import { draftTextHash } from '../drafts/durable-draft-rows'
import type { MobileAutomation } from './automation-reply-schema'
import {
  botAutomationDraft,
  botAutomationUpdates,
  type BotAutomationDraft
} from './bot-automation-edit-draft'

type TypedText = Partial<Pick<BotAutomationDraft, 'name' | 'prompt'>>
type AutomationText = Pick<BotAutomationDraft, 'name' | 'prompt'>
const FIELDS = ['name', 'prompt'] as const
export type AutomationTextField = (typeof FIELDS)[number]

/** Which saved text each field's text started from, as a hash. */
export type TextStarts = Partial<Record<AutomationTextField, string>>
const startField = (field: AutomationTextField) => spareDraftField(`${field}From`)

// As a save compares them.
const asSaved = (text: AutomationText, field: AutomationTextField) =>
  field === 'name' ? text.name.trim() : text.prompt

/** The starts once `text` stands over `saved`: text equal to the saved one starts from it. */
export function textStarts(
  text: AutomationText,
  saved: AutomationText,
  starts: TextStarts
): TextStarts {
  const next = { ...starts }
  for (const field of FIELDS) {
    if (!next[field] || asSaved(text, field) === asSaved(saved, field)) {
      next[field] = draftTextHash(asSaved(saved, field))
    }
  }
  return FIELDS.every((field) => next[field] === starts[field]) ? starts : next
}

/** The starts of an open form's text; `saved` is the automation as last read. */
export function useTextStarts(
  text: AutomationText | null,
  saved: AutomationText | null,
  kept: TextStarts = {}
) {
  const [starts, setStarts] = useState(kept)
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
  asSaved(text, field) !== asSaved(first, field) &&
  starts[field] !== draftTextHash(asSaved(saved, field))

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
      const kept = sends[field] ?? ''
      updateDurableDraftField(key, startField(field), (kept && starts[field]) || '')
      updateDurableDraftField(key, field, kept)
    }
  }
}

/** The text to lay over `saved` and its starts, once loadDurableDraftFields has read them. */
export function keptBotAutomationText(
  key: string,
  saved: MobileAutomation
): { typed: TypedText; starts: TextStarts } {
  const row = readDurableDraftFields(key)
  const { name, prompt } = row
  const typed = { ...(name ? { name } : {}), ...(prompt ? { prompt } : {}) }
  const starts = { name: row[startField('name')], prompt: row[startField('prompt')] }
  keepBotAutomationText(key, saved, typed, starts)
  return { typed, starts }
}

/** Drops what a save sent, but not text typed since; everything without `sent`. */
export function forgetBotAutomationText(key: string, sent?: TypedText) {
  for (const field of FIELDS) {
    const text = readDurableDraftFields(key)[field]
    if (!sent || !text || text === sent[field]) {
      updateDurableDraftField(key, startField(field), '')
      updateDurableDraftField(key, field, '')
    }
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
