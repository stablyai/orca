// Keep disclosures outside windowed rows so scrolling cannot erase reader choices; standalone rows fall back to local state.

import {
  createContext,
  useCallback,
  useContext,
  useInsertionEffect,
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

/** The part of a transcript's disclosures that outlives its rows. */
export type NativeChatDisclosureMemory = Pick<
  NativeChatDisclosureStore,
  'read' | 'toolRunMeasurements'
> & {
  slot: string
  /** Without a chat tab to keep them, the viewport's own disclosures are read from here. */
  holdLocal: (open: ReadonlyMap<string, boolean>) => void
}

function createDisclosureMemory(
  tab: NativeChatViewTab | null,
  slot: string,
  toolRunMeasurements: Map<string, VirtualItem[]>
): NativeChatDisclosureMemory {
  let local = NO_DISCLOSURES
  return {
    slot,
    read: (key) =>
      (tab ? readNativeChatViewMemory<ReadonlyMap<string, boolean>>(tab, slot) : local)?.get(key),
    toolRunMeasurements,
    holdLocal: (open) => {
      local = open
    }
  }
}

/** Reads disclosures above the viewport that owns them, without rerendering as they change. */
export function useNativeChatDisclosureMemory(memoryKey: string): NativeChatDisclosureMemory {
  const tab = useContext(NativeChatViewTabContext)
  const [toolRunMeasurements] = useState(() => new Map<string, VirtualItem[]>())
  return useMemo(
    () => createDisclosureMemory(tab, disclosureSlot(memoryKey), toolRunMeasurements),
    [tab, memoryKey, toolRunMeasurements]
  )
}

/** `memoryKey` names the transcript within its chat tab, so a released chat view returns with its disclosures. */
export function useNativeChatDisclosures(
  memoryKey?: string,
  deferToolRunMount = false,
  memory?: NativeChatDisclosureMemory
): NativeChatDisclosureStore {
  const tab = useContext(NativeChatViewTabContext)
  const slot = memory?.slot ?? disclosureSlot(memoryKey)
  const [open, setOpen] = useNativeChatViewState<ReadonlyMap<string, boolean>>(
    slot,
    NO_DISCLOSURES,
    KEPT_TRANSCRIPTS_PER_TAB
  )
  const [ownMeasurements] = useState(() => new Map<string, VirtualItem[]>())
  const toolRunMeasurements = memory?.toolRunMeasurements ?? ownMeasurements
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
  useInsertionEffect(() => memory?.holdLocal(local), [memory, local])
  return useMemo(() => {
    const reader = tab ? observeDisclosures(tab, slot) : { read: (key: string) => local.get(key) }
    return { ...reader, write, toolRunMeasurements, reasoningScroll, deferToolRunMount }
  }, [tab, slot, local, write, toolRunMeasurements, reasoningScroll, deferToolRunMount])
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
  const open = saved ?? localOpen
  const setOpen = useCallback(
    (next: boolean) => {
      setLocal({ key, initialOpen, open: next })
      if (key !== undefined && write) {
        write(key, next, group)
      }
    },
    [group, initialOpen, key, write]
  )
  return { open, setOpen, deferToolRunMount: store?.deferToolRunMount }
}
