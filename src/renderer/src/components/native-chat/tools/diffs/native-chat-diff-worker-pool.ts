import { useEffect, useSyncExternalStore } from 'react'
import { WorkerPoolManager } from '@pierre/diffs/worker'
import DiffsWorker from '@pierre/diffs/worker/worker.js?worker'
import {
  getFiletypeFromFileName,
  preloadHighlighter,
  registerCustomTheme,
  type FileDiffMetadata
} from '@pierre/diffs'
import type { Theme } from '@pierre/highlights/core'
import {
  ensurePierreHighlightsLoaded,
  isPierreHighlightsReady,
  subscribePierreHighlightsReady
} from '@/lib/syntax-highlighting/pierre-highlights-loader'
import { createListenerSet } from '#shared/collections/listener-set'

const LIGHT_THEME = 'orca-chat-light-plus'
const DARK_THEME = 'orca-chat-dark-plus'

/** Shared by the in-page renderer and the pool. */
export const NATIVE_CHAT_DIFF_RENDER_OPTIONS = {
  theme: { light: LIGHT_THEME, dark: DARK_THEME },
  preferredHighlighter: 'highlights',
  // Longer changed-line pairs get no word marks; the WASM diff keeps shorter ones under a millisecond.
  maxLineDiffLength: 300
} as const

const CHAT_FOREGROUND = 'var(--chat-foreground)'

/** Light+/Dark+, as chat code blocks use, with default-colored text left to the chat's own foreground. */
function withChatForeground(theme: Theme): Theme {
  const text = theme.style.text
  const syntax = Object.fromEntries(
    Object.entries(theme.style.syntax ?? {}).map(([scope, style]) => [
      scope,
      style === text
        ? CHAT_FOREGROUND
        : typeof style !== 'string' && style.color === text
          ? { ...style, color: CHAT_FOREGROUND }
          : style
    ])
  )
  return {
    ...theme,
    style: { ...theme.style, text: CHAT_FOREGROUND, 'editor.foreground': CHAT_FOREGROUND, syntax }
  }
}

for (const [name, load] of [
  [LIGHT_THEME, () => import('@pierre/highlights/themes/light-plus')],
  [DARK_THEME, () => import('@pierre/highlights/themes/dark-plus')]
] as const) {
  registerCustomTheme(name, async () => withChatForeground((await load()).default), 'zed')
}

type SharedPool = {
  pool: WorkerPoolManager
  users: number
  idleTimer?: ReturnType<typeof setTimeout>
}

let shared: SharedPool | undefined

function scheduleTermination(entry: SharedPool): void {
  // Closed cards keep the workers 30 s, so reopening one does not pay startup again.
  entry.idleTimer = setTimeout(() => {
    entry.pool.terminate()
    if (shared === entry) {
      shared = undefined
    }
  }, 30_000)
}

function sharedPool(): SharedPool {
  if (!shared) {
    const pool = new WorkerPoolManager(
      { workerFactory: () => new DiffsWorker(), poolSize: 2 },
      { ...NATIVE_CHAT_DIFF_RENDER_OPTIONS, preferredDiffLib: '@pierre/patches' }
    )
    shared = { pool, users: 0 }
    // A render that never commits must not leave the pool behind.
    scheduleTermination(shared)
  }
  return shared
}

/** Below 4000 characters a worker round trip costs more than highlighting in place; plain text never uses workers. */
function usesWorkers(diff: FileDiffMetadata): boolean {
  return (
    diff.additionCharacterCount + diff.deletionCharacterCount > 4_000 &&
    [diff.name, diff.prevName].some((name) => name && getFiletypeFromFileName(name) !== 'text')
  )
}

/** Counts an open card on the pool; the returned release ends it once the last card has been closed a while. */
function retain(entry: SharedPool | undefined): (() => void) | undefined {
  // An entry ended between render and commit leaves this card highlighting in place, which still draws it.
  if (!entry || shared !== entry) {
    return undefined
  }
  clearTimeout(entry.idleTimer)
  entry.users += 1
  return () => {
    entry.users -= 1
    if (entry.users === 0) {
      scheduleTermination(entry)
    }
  }
}

/** Taken during render: the diff keeps the pool it mounted with. */
export function useNativeChatDiffWorkerPool(
  diff: FileDiffMetadata | undefined
): WorkerPoolManager | undefined {
  const entry = diff && usesWorkers(diff) ? sharedPool() : undefined
  useEffect(() => retain(entry), [entry])
  return entry?.pool
}

const warmed = new Set<string>()
const failedLanguages = new Set<string>()
const failureListeners = createListenerSet()

export function highlighterFailedFor(path: string): boolean {
  return failedLanguages.has(getFiletypeFromFileName(path))
}

export function useNativeChatDiffHighlighterFailed(path: string): boolean {
  return useSyncExternalStore(failureListeners.subscribe, () => highlighterFailedFor(path))
}

/** Diffs tokenize only after Orca's highlighter loads, in the page or in the pool, whose workers also fill the page's shared highlighter. */
export function useNativeChatDiffHighlighterReady(): boolean {
  return useSyncExternalStore(subscribePierreHighlightsReady, isPierreHighlightsReady)
}

/** Loads the highlighter, themes and this file's grammar before its card opens, so rows draw on the opening frame. */
export function warmNativeChatDiffHighlighter(path: string): void {
  const language = getFiletypeFromFileName(path)
  if (warmed.has(language)) {
    return
  }
  warmed.add(language)
  // In-page diffs share Orca's highlighter module, so it must be initialized before they tokenize.
  ensurePierreHighlightsLoaded()
    .then(() =>
      preloadHighlighter({
        themes: [LIGHT_THEME, DARK_THEME],
        langs: [language],
        preferredHighlighter: NATIVE_CHAT_DIFF_RENDER_OPTIONS.preferredHighlighter
      })
    )
    .then(
      () => failedLanguages.delete(language) && failureListeners.notify(),
      () => {
        // The next open tries again.
        warmed.delete(language)
        failedLanguages.add(language)
        failureListeners.notify()
      }
    )
}
