import type { ItemReminderStore } from './bot-item-reminder-store'

export const REMINDER_OPS = [
  'record',
  'origin',
  'due',
  'pending',
  'stale',
  'claim',
  'confirm',
  'facts',
  'receipt',
  'match',
  'cover'
] as const satisfies readonly (keyof ItemReminderStore)[]
export type ReminderRemote = {
  [K in (typeof REMINDER_OPS)[number]]: (
    ...args: Parameters<ItemReminderStore[K]>
  ) => Promise<ReturnType<ItemReminderStore[K]>>
}
