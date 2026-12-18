import { useSyncExternalStore } from 'react'
import * as z from 'zod'
import { OrcaShortcuts } from '../../modules/orca-shortcuts/src/index'
import { shortcutBotSchema } from './shortcut-bots'

const shortcutSendSchema = z.object({
  id: z.string().min(1),
  bot: shortcutBotSchema,
  text: z.string().min(1),
  createdAt: z.number()
})

const sendIdSchema = z.object({ id: z.string().min(1) })

export type ShortcutSend = z.output<typeof shortcutSendSchema>

// Held outside React: the router opens a send's bot, and that bot's session puts it in Home Chat.
let sends: readonly ShortcutSend[] = []
// Sends whose bot the router has opened, which that bot's session may now take.
const opened = new Set<string>()
const listeners = new Set<() => void>()

function notify(): void {
  listeners.forEach((listener) => listener())
}

// A new list, so the router re-renders and moves its head past a send just opened or reopened.
function notifyOpenedChanged(): void {
  sends = [...sends]
  notify()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Reads what Shortcuts queued natively; one that can't be read is dropped rather than retried forever. */
export function refreshShortcutSends(): void {
  const native = OrcaShortcuts
  if (!native) {
    return
  }
  let raw: unknown
  try {
    raw = JSON.parse(native.pendingSends())
  } catch {
    raw = []
  }
  const next: ShortcutSend[] = []
  for (const entry of Array.isArray(raw) ? raw : []) {
    const parsed = shortcutSendSchema.safeParse(entry)
    const unreadable = parsed.success ? null : sendIdSchema.safeParse(entry)
    if (parsed.success) {
      next.push(parsed.data)
    } else if (unreadable?.success) {
      native.finishSend(unreadable.data.id)
    }
  }
  sends = next
  notify()
}

export function useShortcutSends(): readonly ShortcutSend[] {
  return useSyncExternalStore(
    subscribe,
    () => sends,
    () => sends
  )
}

export function markShortcutSendOpened(id: string): void {
  opened.add(id)
  notifyOpenedChanged()
}

export function unmarkShortcutSendOpened(id: string): void {
  if (opened.delete(id)) {
    notifyOpenedChanged()
  }
}

export function isShortcutSendOpened(id: string): boolean {
  return opened.has(id)
}

/** Done with: put in its bot's Home Chat, or refused with an alert. */
export function finishShortcutSend(id: string): void {
  OrcaShortcuts?.finishSend(id)
  opened.delete(id)
  sends = sends.filter((send) => send.id !== id)
  notify()
}

/** The oldest opened send for this bot, which its Home Chat takes next. */
export function useOpenedShortcutSend(
  pairedHostId: string | null | undefined,
  executionHostId: string,
  botId: string | undefined
): ShortcutSend | null {
  const read = () =>
    sends.find(
      (send) =>
        opened.has(send.id) &&
        send.bot.pairedHostId === pairedHostId &&
        send.bot.executionHostId === executionHostId &&
        send.bot.botId === botId
    ) ?? null
  return useSyncExternalStore(subscribe, read, read)
}
