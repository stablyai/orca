import * as z from 'zod'
import { OrcaShortcuts } from '../../modules/orca-shortcuts/src/index'
import { shortcutBotSchema } from './shortcut-bots'

const shortcutSendSchema = z.object({
  id: z.string().min(1),
  bot: shortcutBotSchema,
  text: z.string().min(1),
  createdAt: z.number(),
  triedSessionId: z.string().min(1).optional(),
  // Missing from a try saved before it was kept.
  triedQueued: z.boolean().optional()
})

const sendIdSchema = z.object({ id: z.string().min(1) })

export type ShortcutSend = z.output<typeof shortcutSendSchema>

// Held outside React, so a send survives the router remounting.
let sends: readonly ShortcutSend[] = []
const listeners = new Set<() => void>()

function changed(next: readonly ShortcutSend[]): void {
  sends = next
  listeners.forEach((listener) => listener())
}

export function subscribeShortcutSends(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function pendingShortcutSends(): readonly ShortcutSend[] {
  return sends
}

function dropUnreadable(id: string): void {
  try {
    OrcaShortcuts?.finishSend(id)
  } catch {
    // Locked: it is read, and dropped, again at the next refresh.
  }
}

/** Reads what Shortcuts queued natively; one that can't be parsed is dropped, not retried forever. */
export function refreshShortcutSends(): void {
  let saved: unknown
  try {
    saved = JSON.parse(OrcaShortcuts?.pendingSends() ?? '[]')
  } catch {
    // Locked: read again when Orca is next in front.
    return
  }
  const next: ShortcutSend[] = []
  for (const entry of Array.isArray(saved) ? saved : []) {
    const id = sendIdSchema.safeParse(entry).data?.id
    const send = shortcutSendSchema.safeParse(entry).data
    if (send) {
      next.push(send)
    } else if (id) {
      dropUnreadable(id)
    }
  }
  changed(next)
}

/** Saved before the message goes, so a lost answer is remembered even if Orca is closed. */
export function noteShortcutSendTried(
  id: string,
  tried: { sessionId: string; queued: boolean } | null
): void {
  OrcaShortcuts?.noteTry(id, tried?.sessionId ?? null, tried?.queued ?? null)
  const noted = { triedSessionId: tried?.sessionId, triedQueued: tried?.queued }
  changed(sends.map((send) => (send.id === id ? { ...send, ...noted } : send)))
}

/** False while the phone is locked: the send stays queued, and undecided, until its end is saved. */
export function finishShortcutSend(id: string): boolean {
  try {
    OrcaShortcuts?.finishSend(id)
  } catch {
    return false
  }
  changed(sends.filter((send) => send.id !== id))
  return true
}
