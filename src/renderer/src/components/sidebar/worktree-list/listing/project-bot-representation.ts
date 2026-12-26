import { useSyncExternalStore } from 'react'

type Publisher = {
  owner: symbol
  keys: ReadonlySet<string>
}

let published: Publisher | null = null
const listeners = new Set<() => void>()

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) {
    return false
  }
  for (const key of a) {
    if (!b.has(key)) {
      return false
    }
  }
  return true
}

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

/** Publishes the host-qualified Project Bot keys currently represented under Projects headers. */
export function publishRepresentedProjectBotKeys(owner: symbol, keys: ReadonlySet<string>): void {
  if (published && published.owner === owner && setsEqual(published.keys, keys)) {
    return
  }
  published = { owner, keys: new Set(keys) }
  notify()
}

/** Clears the published set only if `owner` still owns it, preventing remount races. */
export function clearRepresentedProjectBotKeys(owner: symbol): void {
  if (published?.owner !== owner) {
    return
  }
  published = null
  notify()
}

export function readRepresentedProjectBotKeys(): ReadonlySet<string> | null {
  return published?.keys ?? null
}

function subscribeRepresentedProjectBotKeys(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useRepresentedProjectBotKeys(): ReadonlySet<string> | null {
  return useSyncExternalStore(
    subscribeRepresentedProjectBotKeys,
    readRepresentedProjectBotKeys,
    readRepresentedProjectBotKeys
  )
}
