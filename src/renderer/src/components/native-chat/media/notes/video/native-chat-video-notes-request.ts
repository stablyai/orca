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

/** How many notes hosts each chat surface has mounted now. */
const hosts = new Map<HTMLElement, number>()

/** Marks a notes host for the chat at `root` as mounted; the returned function, on unmount, drops
 *  that chat's open request once no host for it is left. So the window holds no chat that went,
 *  and coming back to one never reopens a viewer whose notes already left with it. Checked after a
 *  microtask, so a host that remounts at once (a development double mount) keeps its request. */
export function holdNativeChatVideoNotesHost(root: HTMLElement): () => void {
  hosts.set(root, (hosts.get(root) ?? 0) + 1)
  return () => {
    const left = (hosts.get(root) ?? 1) - 1
    if (left > 0) {
      hosts.set(root, left)
    } else {
      hosts.delete(root)
    }
    queueMicrotask(() => {
      if (!hosts.has(root) && current?.root === root) {
        current = null
        emit()
      }
    })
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
