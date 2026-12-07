import AsyncStorage from '@react-native-async-storage/async-storage'
import { terminalDisplayModeSet } from '../mobile-session-terminal-operations'

const STORAGE_KEY = 'orca:terminal-preferred-display-modes-v1'
const MAX_ENTRIES = 200

export type PreferredTerminalDisplayMode = 'phone' | 'desktop'

type TerminalViewport = { cols: number; rows: number }

const memoryStore = new Map<string, PreferredTerminalDisplayMode>()
const sessionTouchedKeys = new Set<string>()
let hydrated = false
let hydratePromise: Promise<void> | null = null

function trimToMaxEntries(): void {
  while (memoryStore.size > MAX_ENTRIES) {
    const oldest = memoryStore.keys().next().value
    if (oldest === undefined) {
      break
    }
    memoryStore.delete(oldest)
  }
}

function persistAsync(): void {
  if (!hydrated) {
    void hydratePreferredTerminalDisplayModes()
    return
  }
  void AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(memoryStore))).catch(
    () => {}
  )
}

export function terminalDisplayModeScopeKey(
  hostId: string,
  executionHost: string | null | undefined,
  handle: string
): string {
  return `${hostId}\0${executionHost ?? ''}\0${handle}`
}

export function isPreferredTerminalDisplayModesHydrated(): boolean {
  return hydrated
}

export function hydratePreferredTerminalDisplayModes(): Promise<void> {
  if (hydratePromise) {
    return hydratePromise
  }
  hydratePromise = (async () => {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY)
      if (!raw) {
        return
      }
      const parsed: unknown = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return
      }
      const restored = new Map<string, PreferredTerminalDisplayMode>()
      for (const [key, value] of Object.entries(parsed)) {
        if (!sessionTouchedKeys.has(key) && (value === 'phone' || value === 'desktop')) {
          restored.set(key, value)
        }
      }
      // Keep current-session writes in newest LRU positions ahead of hydrated storage entries.
      const sessionEntries = [...memoryStore.entries()]
      memoryStore.clear()
      for (const [key, value] of restored) {
        memoryStore.set(key, value)
      }
      for (const [key, value] of sessionEntries) {
        memoryStore.set(key, value)
      }
      trimToMaxEntries()
    } catch {
      // Malformed or unavailable storage leaves in-memory state intact.
    } finally {
      hydrated = true
      if (sessionTouchedKeys.size > 0) {
        persistAsync()
      }
    }
  })()
  return hydratePromise
}

export function getPreferredTerminalDisplayMode(
  scopeKey: string
): PreferredTerminalDisplayMode | null {
  return memoryStore.get(scopeKey) ?? null
}

export function setPreferredTerminalDisplayMode(
  scopeKey: string,
  mode: PreferredTerminalDisplayMode | null
): void {
  sessionTouchedKeys.add(scopeKey)
  memoryStore.delete(scopeKey)
  if (mode !== null) {
    memoryStore.set(scopeKey, mode)
    trimToMaxEntries()
  }
  persistAsync()
}

export function createPreferredPhoneModeReasserter(options: {
  scopeKey: string
  handle: string
  client: Parameters<typeof terminalDisplayModeSet.request>[0]
  clientId: string
  covered: boolean
  getViewport: () => TerminalViewport | null
  isCurrent: () => boolean
  adoptDisplayMode: (mode: unknown) => void
}) {
  let attempted = false
  let inFlight = false

  const reassert = (): boolean => {
    if (attempted || options.covered || !options.isCurrent()) {
      return false
    }
    attempted = true
    inFlight = true
    options.adoptDisplayMode('phone')
    const viewport = options.getViewport()
    void terminalDisplayModeSet
      .request(options.client, {
        terminal: options.handle,
        mode: 'auto',
        client: { id: options.clientId, type: 'mobile' },
        ...(viewport ? { viewport } : {})
      })
      .then(
        (response) => {
          const accepted = response ? terminalDisplayModeSet.interpret(response).accepted : false
          if (!accepted && options.isCurrent()) {
            options.adoptDisplayMode('desktop')
          }
        },
        () => {
          if (options.isCurrent()) {
            options.adoptDisplayMode('desktop')
          }
        }
      )
      .finally(() => {
        inFlight = false
      })
    return true
  }

  return {
    adoptInitial(reportedMode: unknown): boolean {
      if (!options.covered && reportedMode === 'desktop') {
        if (getPreferredTerminalDisplayMode(options.scopeKey) === 'phone') {
          return reassert()
        }
        if (!isPreferredTerminalDisplayModesHydrated()) {
          options.adoptDisplayMode(reportedMode)
          void hydratePreferredTerminalDisplayModes().then(() => {
            if (
              options.isCurrent() &&
              getPreferredTerminalDisplayMode(options.scopeKey) === 'phone'
            ) {
              reassert()
            }
          })
          return false
        }
      }
      options.adoptDisplayMode(reportedMode)
      return false
    },
    adoptResized(reportedMode: unknown): void {
      options.adoptDisplayMode(reportedMode)
      if (reportedMode === 'desktop' && !inFlight) {
        setPreferredTerminalDisplayMode(options.scopeKey, 'desktop')
      }
    }
  }
}
