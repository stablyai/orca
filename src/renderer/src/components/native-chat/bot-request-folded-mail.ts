// Mail a bot-request card already shows (its answer, or Orca's word that none came): the chat folds
// the "Message from" notice for it into the card rather than drawing the mailbox pointer.
import { useMemo, useSyncExternalStore } from 'react'
import type { AgentMessageSource } from '../../../../shared/agent-session/journal/agent-session-message-source'
import { mailNoticeMessageIds } from '../../../../shared/bots/bot-request-card-view'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'

const folded = new Set<string>()
// The same IDs in fold order, so a transcript reads only the folds since its last read. Like
// `folded`, it holds each distinct folded mail ID once for the window's life.
const foldOrder: string[] = []
let publishPending = false
const listeners = new Set<() => void>()

export function foldBotRequestMail(ids: readonly string[]): void {
  const previousSize = folded.size
  for (const id of ids) {
    if (!folded.has(id)) {
      folded.add(id)
      foldOrder.push(id)
    }
  }
  if (folded.size === previousSize || publishPending) {
    return
  }
  publishPending = true
  queueMicrotask(() => {
    publishPending = false
    for (const listener of listeners) {
      listener()
    }
  })
}

const EMPTY: ReadonlySet<string> = new Set()

/** A snapshot that keeps its set's identity until another of these rows' mail folds. */
function foldedMailSnapshot(
  rows: readonly NativeChatMessage[] | undefined
): () => ReadonlySet<string> {
  const ids = new Set(rows?.flatMap((row) => mailNoticeMessageIds(row.from)))
  // The first read checks these rows' IDs; later reads check only the folds since, not every row.
  let read = -1
  let selected = EMPTY
  return () => {
    if (!ids.size || read === foldOrder.length) {
      return selected
    }
    const found =
      read < 0
        ? [...ids].filter((id) => folded.has(id))
        : foldOrder.slice(read).filter((id) => ids.has(id))
    read = foldOrder.length
    if (found.length > 0) {
      selected = new Set([...selected, ...found])
    }
    return selected
  }
}

export function useBotRequestFoldedMail(
  rows: readonly NativeChatMessage[] | undefined
): ReadonlySet<string> {
  const snapshot = useMemo(() => foldedMailSnapshot(rows), [rows])
  return useSyncExternalStore(rows ? subscribe : subscribeNothing, snapshot)
}

const subscribeNothing = (): (() => void) => () => {}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Whether every message a mail notice points at is shown on a request card. */
export function useFoldedIntoBotRequest(from: AgentMessageSource | undefined): boolean {
  const mail = mailNoticeMessageIds(from)
  // The row's own answer is the snapshot, so a fold elsewhere re-renders no other row.
  return useSyncExternalStore(
    subscribe,
    () => mail.length > 0 && mail.every((messageId) => folded.has(messageId))
  )
}
