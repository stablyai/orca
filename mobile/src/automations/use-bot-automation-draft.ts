import { useMemo } from 'react'
import * as z from 'zod'
import type { AutomationBotTarget } from '../../../src/shared/automations/automation-definition'
import { updateDurableDraftField, useDurableDraftField } from '../drafts/durable-draft-fields'
import type { MobileAutomation } from './automation-reply-schema'
import { botAutomationDraft, type BotAutomationDraft } from './bot-automation-edit-draft'

// Looser than the host's schema, which refuses a channel or issue still being typed.
const targetSchema = z.object({
  botId: z.string(),
  runsIn: z.string(),
  resultsTo: z.union([z.string(), z.record(z.string(), z.string())])
})
const editsSchema = z
  .object({
    name: z.string(),
    prompt: z.string(),
    target: z.custom<AutomationBotTarget>((value) => targetSchema.safeParse(value).success),
    eventsOnly: z.boolean(),
    rrule: z.string()
  })
  .partial()

/** The form over `saved`; its edits are kept under `key` until `forget`, so a form that goes away loses none. */
export function useBotAutomationDraft(key: string, saved: MobileAutomation | null) {
  const [name] = useDurableDraftField(key, 'name')
  const [prompt] = useDurableDraftField(key, 'prompt')
  const [target] = useDurableDraftField(key, 'target')
  const [eventsOnly] = useDurableDraftField(key, 'eventsOnly')
  const [rrule] = useDurableDraftField(key, 'rrule')
  const kept = Object.entries({ name, prompt, target, eventsOnly, rrule }).filter(([, v]) => v)
  const json = `{${kept.map(([field, value]) => `"${field}":${value}`).join()}}`
  const original = useMemo(() => saved && botAutomationDraft(saved), [saved])
  const draft = useMemo(
    () => original && { ...original, ...editsSchema.catch({}).parse(JSON.parse(json)) },
    [original, json]
  )
  return {
    draft,
    change: (patch: Partial<BotAutomationDraft>) => {
      const before = new Map(Object.entries(original ?? {}))
      for (const [field, value] of Object.entries(patch)) {
        const next = JSON.stringify(value)
        updateDurableDraftField(key, field, next === JSON.stringify(before.get(field)) ? '' : next)
      }
    },
    // Text typed since, in this form opened again, stays.
    forget: () => {
      for (const [field, value] of kept) {
        updateDurableDraftField(key, field, (current) => (current === value ? '' : current))
      }
    }
  }
}
