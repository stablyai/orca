import { useSyncExternalStore } from 'react'
import { createListenerSet } from '../../../src/shared/collections/listener-set'

// Text a draft-mode write could not send yet. Page memory only: it outlives the sheet, not the app.
let drafts: ReadonlyMap<string, string> = new Map()
const listeners = createListenerSet()

export function readHostMutationDraft(key: string): string | undefined {
  return drafts.get(key)
}

export function setHostMutationDraft(key: string, text: string | null): void {
  if (drafts.get(key) === (text ?? undefined)) {
    return
  }
  const next = new Map(drafts)
  if (text === null) {
    next.delete(key)
  } else {
    next.set(key, text)
  }
  drafts = next
  listeners.notify()
}

export function useHostMutationDrafts(): ReadonlyMap<string, string> {
  return useSyncExternalStore(listeners.subscribe, () => drafts)
}
