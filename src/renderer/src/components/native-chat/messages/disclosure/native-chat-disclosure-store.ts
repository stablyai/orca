// Keep disclosures outside windowed rows so scrolling cannot erase reader choices; standalone rows fall back to local state.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore
} from 'react'
import type { VirtualItem } from '@tanstack/react-virtual'
import {
  KEPT_TRANSCRIPTS_PER_TAB,
  NativeChatViewTabContext,
  readNativeChatViewMemory,
  subscribeToNativeChatViewTab,
  type NativeChatViewTab,
  useNativeChatViewState
} from '../../pane/ownership/native-chat-view-memory'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

export type NativeChatDisclosureStore = {
  deferToolRunMount?: boolean
  subscribe?: (listener: () => void) => () => void
  trackOpen?: (close: () => void) => () => void
  read: (key: string) => boolean | undefined
  /** Opening with `group` (a key prefix) closes that group's other open keys: one open at a time. */
  write: (key: string, open: boolean, group?: string) => void
  toolRunMeasurements: Map<string, VirtualItem[]>
  reasoningScroll: Map<string, NativeChatReasoningScroll>
}

/** Where a reader left a reasoning box, so its live and finished boxes share one position. */
export type NativeChatReasoningScroll = { followsEnd: boolean; scrollTop: number }

export const NativeChatDisclosureContext = createContext<NativeChatDisclosureStore | null>(null)

/** Bound disclosure memory across long-lived sessions. */
export const MAX_NATIVE_CHAT_DISCLOSURES = 512

const NO_DISCLOSURES: ReadonlyMap<string, boolean> = new Map()

const disclosureSlot = (memoryKey = ''): string => `disclosures:${memoryKey}`

// One tab listener per transcript. Scrolling and other changes to the tab leave every disclosure alone.
function observeDisclosures(tab: NativeChatViewTab, slot: string) {
  const read = () => readNativeChatViewMemory<ReadonlyMap<string, boolean>>(tab, slot)
  const listeners = new Set<() => void>()
  let detach: (() => void) | undefined
  function subscribe(listener: () => void): () => void {
    if (listeners.size === 0) {
      let previous = read()
      detach = subscribeToNativeChatViewTab(tab.tabId, () => {
        const next = read()
        if (next !== previous) {
          previous = next
          listeners.forEach((notify) => notify())
        }
      })
    }
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) {
        detach?.()
        detach = undefined
      }
    }
  }
  return { read: (key: string) => read()?.get(key), subscribe }
}

/** Reads what a chat tab remembers of being opened, without rerendering as it changes. */
export function useNativeChatDisclosureReader(
  memoryKey?: string
): (key: string) => boolean | undefined {
  const tab = useContext(NativeChatViewTabContext)
  return useCallback(
    (key) =>
      tab
        ? readNativeChatViewMemory<ReadonlyMap<string, boolean>>(
            tab,
            disclosureSlot(memoryKey)
          )?.get(key)
        : undefined,
    [tab, memoryKey]
  )
}

/** `memoryKey` names the transcript within its chat tab, so a released chat view returns with its disclosures. */
export function useNativeChatDisclosures(
  memoryKey?: string,
  deferToolRunMount = false
): NativeChatDisclosureStore {
  return useNativeChatTranscriptDisclosures(memoryKey, deferToolRunMount).store
}

// Line wrapping is a reading preference, not an expanded detail.
function isExpanded(open: boolean, key: string): boolean {
  return open && !key.startsWith('code-wrap:')
}

export function useNativeChatTranscriptDisclosures(memoryKey?: string, deferToolRunMount = false) {
  const tab = useContext(NativeChatViewTabContext)
  const slot = disclosureSlot(memoryKey)
  const [open, setOpen] = useNativeChatViewState<ReadonlyMap<string, boolean>>(
    slot,
    NO_DISCLOSURES,
    KEPT_TRANSCRIPTS_PER_TAB
  )
  // Local and default-open rows have no saved choice until the reader closes them.
  const [unsaved] = useState(() => new Set<() => void>())
  const [hasUnsaved, setHasUnsaved] = useState(false)
  const trackOpen = useCallback(
    (close: () => void) => {
      unsaved.add(close)
      setHasUnsaved(true)
      return () => {
        unsaved.delete(close)
        setHasUnsaved(unsaved.size > 0)
      }
    },
    [unsaved]
  )
  const [toolRunMeasurements] = useState(() => new Map<string, VirtualItem[]>())
  const [reasoningScroll] = useState(() => new Map<string, NativeChatReasoningScroll>())
  const write = useCallback(
    (key: string, next: boolean, group?: string) => {
      // A block the reader reopens starts afresh; only a live box and its finished row share a position.
      reasoningScroll.delete(key)
      setOpen((current) => {
        const others =
          next && group !== undefined
            ? [...current].filter(
                ([other, open]) => open && other !== key && other.startsWith(group)
              )
            : []
        if (current.get(key) === next && others.length === 0) {
          return current
        }
        const updated = new Map(current)
        for (const [other] of others) {
          updated.set(other, false)
        }
        updated.set(key, next)
        if (updated.size > MAX_NATIVE_CHAT_DISCLOSURES) {
          const oldest = updated.keys().next().value
          if (oldest !== undefined && oldest !== key) {
            updated.delete(oldest)
          }
        }
        return updated
      })
    },
    [reasoningScroll, setOpen]
  )
  // A tab-backed context stays stable so opening a result only rerenders the rows whose values changed.
  const local = tab ? NO_DISCLOSURES : open
  const store = useMemo(() => {
    const reader = tab ? observeDisclosures(tab, slot) : { read: (key: string) => local.get(key) }
    return { ...reader, write, trackOpen, toolRunMeasurements, reasoningScroll, deferToolRunMount }
  }, [tab, slot, local, write, trackOpen, toolRunMeasurements, reasoningScroll, deferToolRunMount])
  const hasExpanded = useMemo(() => {
    for (const [key, value] of open) {
      if (isExpanded(value, key)) {
        return true
      }
    }
    return false
  }, [open])
  const collapse = () => {
    unsaved.forEach((close) => close())
    reasoningScroll.clear()
    toolRunMeasurements.clear()
    if (!hasExpanded) {
      return
    }
    setOpen((current) => {
      const next = new Map(current)
      current.forEach((value, key) => {
        if (isExpanded(value, key)) {
          next.set(key, false)
        }
      })
      return next
    })
  }
  return { store, collapse: hasExpanded || hasUnsaved ? collapse : undefined }
}

export type NativeChatDisclosure = {
  deferToolRunMount?: boolean
  open: boolean
  /** A reader's choice: remembered past this row's lifetime when keyed. */
  setOpen: (next: boolean) => void
}

export function useNativeChatDisclosure(
  key: string | undefined,
  initialOpen: boolean,
  /** A key prefix whose disclosures open one at a time. */
  group?: string
): NativeChatDisclosure {
  const store = useContext(NativeChatDisclosureContext)
  const [local, setLocal] = useState({ key, initialOpen, open: initialOpen })
  const write = store?.write
  const isStored = key !== undefined && store !== null
  const localOpen =
    local.key === key && local.initialOpen === initialOpen ? local.open : initialOpen
  const read = () => (isStored ? store.read(key) : undefined)
  const saved = useSyncExternalStore(
    isStored && store.subscribe ? store.subscribe : subscribeToNothing,
    read,
    read
  )
  const open = isStored ? (saved ?? initialOpen) : localOpen
  const setOpen = useCallback(
    (next: boolean) => {
      if (key !== undefined && write) {
        write(key, next, group)
      } else {
        setLocal({ key, initialOpen, open: next })
      }
    },
    [group, initialOpen, key, write]
  )
  const trackOpen = store?.trackOpen
  useEffect(() => {
    return open && saved === undefined ? trackOpen?.(() => setOpen(false)) : undefined
  }, [open, saved, setOpen, trackOpen])
  return { open, setOpen, deferToolRunMount: store?.deferToolRunMount }
}
