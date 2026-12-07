import { useSyncExternalStore } from 'react'

/** A video a chat link asked to open in the notes viewer. */
export type NativeChatVideoNotesRequest = {
  path: string
  title: string
  /** The chat the link is in, found when it was clicked: the viewer stays with this chat even when
   *  the link's row is scrolled away or replaced while it is open. */
  root: HTMLElement
  /** The link, for focus on close while it is still shown. */
  opener: HTMLElement
  /** The editor tab the link would have opened. */
  openInEditor: () => void
}

let current: NativeChatVideoNotesRequest | null = null
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) {
    listener()
  }
}

/** Opens `request` in its chat's notes viewer. */
export function openNativeChatVideoNotes(request: NativeChatVideoNotesRequest): void {
  current = request
  emit()
}

export function closeNativeChatVideoNotes(request: NativeChatVideoNotesRequest): void {
  if (current === request) {
    current = null
    emit()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The open request for the chat whose root is `root`; null for every other chat. */
export function useNativeChatVideoNotesRequest(
  root: React.RefObject<HTMLElement | null>
): NativeChatVideoNotesRequest | null {
  return useSyncExternalStore(subscribe, () =>
    current && root.current !== null && current.root === root.current ? current : null
  )
}
