import { useEffect, useSyncExternalStore } from 'react'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import {
  setEmojiShortcodeDatasetLoader,
  type EmojiShortcodeDataset
} from '../../../../../shared/text/emoji-shortcode-catalog'

// The 170 KB shortcode table loads when an emoji surface opens, not with the chunks that preload it.
let loaded = false
let pending: Promise<void> | null = null
const listeners = new Set<() => void>()

export function registerWorkspaceEmojiShortcodeDataset(dataset: EmojiShortcodeDataset): void {
  if (loaded) {
    return
  }
  setEmojiShortcodeDatasetLoader(() => dataset)
  loaded = true
  for (const listener of Array.from(listeners)) {
    listener()
  }
}

export function isWorkspaceEmojiShortcodeDatasetLoaded(): boolean {
  return loaded
}

export function loadWorkspaceEmojiShortcodeDataset(): Promise<void> {
  if (loaded) {
    return Promise.resolve()
  }
  pending ??= loadChunkWithRetry(() => import('./workspace-emoji-shortcode-dataset-eager'), {
    reloadKey: 'workspace-emoji-shortcode-dataset',
    canRecover: () => false
  }).then(
    () => undefined,
    (error) => {
      // Clear the memo so the next keystroke or picker open can retry a transient chunk failure.
      pending = null
      console.warn('[workspace-emoji] shortcode dataset failed to load:', error)
    }
  )
  return pending
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Starts the dataset load while an emoji-aware field is mounted and rerenders once it resolves. */
export function useWorkspaceEmojiShortcodeDataset(enabled = true): boolean {
  const ready = useSyncExternalStore(
    subscribe,
    isWorkspaceEmojiShortcodeDatasetLoaded,
    isWorkspaceEmojiShortcodeDatasetLoaded
  )
  useEffect(() => {
    if (enabled && !ready) {
      void loadWorkspaceEmojiShortcodeDataset()
    }
  }, [enabled, ready])
  return ready
}
