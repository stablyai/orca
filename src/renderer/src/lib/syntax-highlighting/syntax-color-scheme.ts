import { createContext, useContext, useSyncExternalStore } from 'react'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

export type SyntaxColorScheme = 'light' | 'dark'

/** Provided by surfaces that pin their own color scheme independently of the document root. */
export const SyntaxColorSchemeContext = createContext<SyntaxColorScheme | null>(null)

export function normalizeSyntaxColorScheme(value: unknown): SyntaxColorScheme | null {
  return value === 'light' || value === 'dark' ? value : null
}

export function readDocumentColorScheme(): SyntaxColorScheme {
  return typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
    ? 'dark'
    : 'light'
}

export function readElementColorScheme(element: Element | null): SyntaxColorScheme {
  const pinned = element
    ?.closest('[data-native-chat-scheme]')
    ?.getAttribute('data-native-chat-scheme')
  if (pinned === 'light' || pinned === 'dark') {
    return pinned
  }
  return readDocumentColorScheme()
}

const listeners = new Set<() => void>()
let observer: MutationObserver | null = null
let lastDocumentScheme: SyntaxColorScheme = readDocumentColorScheme()

function notifyIfChanged(): void {
  const next = readDocumentColorScheme()
  if (next === lastDocumentScheme) {
    return
  }
  lastDocumentScheme = next
  for (const listener of listeners) {
    listener()
  }
}

export function subscribeDocumentColorScheme(listener: () => void): () => void {
  listeners.add(listener)
  if (!observer && typeof document !== 'undefined' && typeof MutationObserver !== 'undefined') {
    lastDocumentScheme = readDocumentColorScheme()
    observer = new MutationObserver(notifyIfChanged)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class']
    })
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && observer) {
      observer.disconnect()
      observer = null
    }
  }
}

export function useSyntaxColorScheme(): SyntaxColorScheme {
  const pinned = useContext(SyntaxColorSchemeContext)
  const documentScheme = useSyncExternalStore<SyntaxColorScheme>(
    pinned !== null ? subscribeToNothing : subscribeDocumentColorScheme,
    pinned !== null ? () => pinned : readDocumentColorScheme,
    () => pinned ?? 'light'
  )
  return pinned ?? documentScheme
}
