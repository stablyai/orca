// The name and prompt typed for an agent's automation, kept while they are neither saved nor discarded.
import { readDurableDraftFields, updateDurableDraftField } from '../drafts/durable-draft-fields'
import type { MobileAutomation } from './automation-reply-schema'
import {
  botAutomationDraft,
  botAutomationUpdates,
  type BotAutomationDraft
} from './bot-automation-edit-draft'

type TypedText = Partial<Pick<BotAutomationDraft, 'name' | 'prompt'>>
const FIELDS = ['name', 'prompt'] as const

/** Keeps the typed fields as a save would send them; one it wouldn't send is dropped. */
export function keepBotAutomationText(key: string, saved: MobileAutomation, typed: TypedText) {
  const sends = botAutomationUpdates(saved, { ...botAutomationDraft(saved), ...typed }, 0)
  for (const field of FIELDS) {
    if (typed[field] !== undefined) {
      updateDurableDraftField(key, field, sends[field] ?? '')
    }
  }
}

/** The text to lay over `saved`, once loadDurableDraftFields has read it. */
export function keptBotAutomationText(key: string, saved: MobileAutomation): TypedText {
  const { name, prompt } = readDurableDraftFields(key)
  const typed = { ...(name ? { name } : {}), ...(prompt ? { prompt } : {}) }
  keepBotAutomationText(key, saved, typed)
  return typed
}

/** Drops what a save sent, but not text typed since; everything without `sent`. */
export function forgetBotAutomationText(key: string, sent?: TypedText) {
  for (const field of FIELDS) {
    updateDurableDraftField(key, field, (text) => (sent && text !== sent[field] ? text : ''))
  }
}
