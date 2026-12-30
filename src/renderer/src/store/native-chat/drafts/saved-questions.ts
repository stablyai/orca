import type { NativeChatComposerDraftImage } from './native-chat-composer-draft-storage'
import type { JSONContent } from '@tiptap/react'

export type SavedQuestion = {
  id: string
  epoch: string
  sequence?: number
  revision: number
  source: number
  text: string
  images?: readonly NativeChatComposerDraftImage[]
  document?: JSONContent
  operation?: string
  forking?: true
}

export type QuestionChange =
  | { kind: 'deleteChat'; reviewed: readonly SavedQuestion[] }
  | { kind: 'append'; item: SavedQuestion }
  | { kind: 'edit'; item: SavedQuestion; text: string }
  | { kind: 'move'; item: SavedQuestion; to: string }
  | { kind: 'remove'; item: SavedQuestion }
  | {
      kind: 'claim'
      item: SavedQuestion
      operation: string
      epoch: string
      floor: number
      forking?: boolean
    }
  | { kind: 'release' | 'accepted'; item: SavedQuestion; operation: string }

export function ordinaryQuestion(
  text: string,
  images?: readonly NativeChatComposerDraftImage[]
): boolean {
  return (!!text.trim() || !!images?.length) && !text.trimStart().startsWith('/')
}

export function changeQuestions(rows: SavedQuestion[], change: QuestionChange): SavedQuestion[] {
  if (change.kind === 'deleteChat') {
    const reviewed = new Map(change.reviewed.map((item) => [item.id, item.revision]))
    return rows.filter((item) => reviewed.get(item.id) !== item.revision)
  }
  const { item } = change
  const index = rows.findIndex((row) => row.id === item.id)
  if (change.kind === 'append') {
    if (!ordinaryQuestion(item.text, item.images) || item.operation) {
      throw new Error('Invalid draft')
    }
    if (
      index !== -1 ||
      rows.some(
        (row) => row.source === item.source && row.epoch === item.epoch && row.text === item.text
      )
    ) {
      return rows
    }
    return [...rows, item]
  }
  const current = rows[index]
  if (change.kind === 'accepted' && !current) {
    return rows
  }
  if (
    change.kind === 'release' &&
    current &&
    !current.operation &&
    current.revision === item.revision + 1
  ) {
    return rows
  }
  if (!current || current.revision !== item.revision || current.operation !== item.operation) {
    throw new Error('Draft changed')
  }
  const next = rows.slice()
  const update = (patch: Partial<SavedQuestion>) => {
    next[index] = { ...current, ...patch, revision: current.revision + 1 }
  }
  switch (change.kind) {
    case 'move': {
      const to = rows.findIndex((row) => row.id === change.to)
      if (to === -1) {
        throw new Error('Destination changed')
      }
      next.splice(index, 1)
      next.splice(to, 0, current)
      break
    }
    case 'claim':
      if (
        current.operation ||
        current.epoch !== change.epoch ||
        (current.sequence ?? 0) < change.floor ||
        !ordinaryQuestion(current.text, current.images)
      ) {
        throw new Error('Cannot send')
      }
      update({ operation: change.operation, ...(change.forking ? { forking: true as const } : {}) })
      break
    case 'accepted':
    case 'release':
      if (!current.operation || current.operation !== change.operation) {
        throw new Error('Delivery changed')
      }
      if (change.kind === 'accepted') {
        next.splice(index, 1)
      } else {
        update({ operation: undefined, forking: undefined })
      }
      break
    case 'edit':
      if (current.operation || !ordinaryQuestion(change.text, current.images)) {
        throw new Error('Cannot edit')
      }
      update({ text: change.text, document: undefined })
      break
    case 'remove':
      if (current.operation) {
        throw new Error('Check delivery')
      }
      next.splice(index, 1)
  }
  return next
}

// Acquire this before publishing a claim. A moved tab can recover that exact
// operation only after delivery settles or Chromium closes the sending window.
function questionDeliveryLock(operation: string): string {
  return `orca:saved-question:${operation}`
}

export async function withQuestionDelivery(
  operation: string,
  send: () => Promise<void>
): Promise<void> {
  const name = questionDeliveryLock(operation)
  if (navigator.locks) {
    return navigator.locks.request(name, send)
  }
  // HTTP Remote Web has IndexedDB but no Web Locks. Keep an empty, operation-specific
  // database open as a lifetime marker. Its deletion waits for the connection to close,
  // even when a sending window disappears. No draft transaction stays open across a send.
  const marker = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(name)
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => reject(open.error)
  })
  try {
    await send()
  } finally {
    marker.close()
    indexedDB.deleteDatabase(name)
  }
}

export function waitForQuestionDelivery(operation: string, signal: AbortSignal): Promise<void> {
  const name = questionDeliveryLock(operation)
  if (navigator.locks) {
    return navigator.locks.request(name, { mode: 'shared', signal }, () => {})
  }
  // Only a published claim gets here, so the sender already opened the marker.
  return new Promise<void>((resolve, reject) => {
    const removal = indexedDB.deleteDatabase(name)
    removal.onsuccess = () => resolve()
    removal.onerror = () => reject(removal.error)
  })
}

export function savedQuestionOwner(environmentId: string | null, sessionId: string): string {
  return JSON.stringify([environmentId, sessionId])
}

const database = 'orca-native-chat-saved-questions-v1'
const listeners = new EventTarget()
let channel: BroadcastChannel | undefined

function notify(owner: string): void {
  listeners.dispatchEvent(new Event(owner))
}

export function subscribeQuestions(owner: string, read: () => void): () => void {
  if (!channel) {
    channel = new BroadcastChannel(database)
    channel.onmessage = (event) => notify(event.data)
  }
  listeners.addEventListener(owner, read)
  return () => listeners.removeEventListener(owner, read)
}

// A read-modify-write transaction serializes competing windows, including send claims.
export async function savedQuestions(
  owner: string,
  change?: QuestionChange
): Promise<SavedQuestion[]> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(database, 1)
    open.onupgradeneeded = () => open.result.createObjectStore('lists')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => resolve(open.result)
  })
  try {
    const rows = await new Promise<SavedQuestion[]>((resolve, reject) => {
      const tx = db.transaction('lists', change ? 'readwrite' : 'readonly', {
        durability: 'strict'
      })
      const lists = tx.objectStore('lists')
      const read = lists.get(owner)
      let result: SavedQuestion[]
      tx.oncomplete = () => resolve(result)
      tx.onabort = () => reject(tx.error ?? new Error('Draft conflict'))
      read.onsuccess = () => {
        try {
          const saved = read.result === undefined ? [] : read.result
          if (
            !Array.isArray(saved) ||
            !saved.every(
              (row) =>
                typeof row?.id === 'string' &&
                typeof row.epoch === 'string' &&
                typeof row.text === 'string' &&
                Number.isSafeInteger(row.revision)
            )
          ) {
            throw new Error('Invalid list')
          }
          result = change ? changeQuestions(saved, change) : saved
          if (change) {
            if (result.length) {
              lists.put(result, owner)
            } else {
              lists.delete(owner)
            }
          }
        } catch {
          tx.abort()
        }
      }
    })
    if (change) {
      notify(owner)
      channel?.postMessage(owner)
    }
    return rows
  } finally {
    db.close()
  }
}
