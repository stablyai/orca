// Store disclosures above recycled transcript rows so opened tools remain open when rows remount.

import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useState,
  useSyncExternalStore
} from 'react'
import { setBoundedScopeCacheEntry } from '../../../../../../src/shared/native-chat/input/composer/native-chat-scope-cache'
import {
  createMobileNativeChatOpenCards,
  type MobileNativeChatOpenCards
} from '../kit/mobile-native-chat-open-cards'
import { MobileNativeChatScrollRoots } from './mobile-native-chat-scroll-roots'
import { MAX_CACHED_TRANSCRIPTS } from '../persistence/mobile-native-chat-transcript-cache'
import type { MobileNativeChatRootPosition } from './mobile-native-chat-scroll-root-handle'
import { subscribeToNothing } from '../../../../../../src/shared/collections/subscribe-to-nothing'

export type MobileNativeChatRunScroll = MobileNativeChatRootPosition

export type MobileNativeChatDisclosureStore = {
  read: (key: string) => boolean | undefined
  write: (key: string, open: boolean) => void
  subscribeKey?: (key: string, listener: () => void) => () => void
  // Keep scroll offsets outside React state so scrolling a run cannot rerender the transcript.
  runScroll: Map<string, MobileNativeChatRunScroll>
  roots: MobileNativeChatScrollRoots
  /** The cards waiting on the reader; absent where a list draws no bot cards. */
  cards?: MobileNativeChatOpenCards
}

export const MobileNativeChatDisclosureContext =
  createContext<MobileNativeChatDisclosureStore | null>(null)

/** The transcript row a Markdown body draws in, so reader choices inside it outlive the row's mount. */
export const MobileNativeChatMarkdownRowKeyContext = createContext<string | undefined>(undefined)

export const MobileChatCodeWrapsContext = createContext(false)

export const MAX_DISCLOSURES = 512

type ScopedDisclosures = {
  scopeKey: string
  open: Map<string, boolean>
  runScroll: Map<string, MobileNativeChatRunScroll>
  roots: MobileNativeChatScrollRoots
  store: MobileNativeChatDisclosureStore
}

type KeptDisclosures = Map<
  string,
  { open: Map<string, boolean>; runScroll: Map<string, MobileNativeChatRunScroll> }
>

function chatDisclosuresOf(kept: KeptDisclosures, scopeKey: string): ScopedDisclosures {
  const chat = kept.get(scopeKey)
  const open = chat?.open ?? new Map<string, boolean>()
  const runScroll = chat?.runScroll ?? new Map<string, MobileNativeChatRunScroll>()
  const roots = new MobileNativeChatScrollRoots(runScroll, MAX_DISCLOSURES)
  const keyListeners = new Map<string, Set<() => void>>()

  const notifyKey = (key: string) => {
    keyListeners.get(key)?.forEach((listener) => listener())
  }

  const store: MobileNativeChatDisclosureStore = {
    read: (key: string) => open.get(key),
    write: (key: string, next: boolean) => {
      // A code block's wrap choice owns no scroll area.
      if (!next && !key.startsWith('code-wrap:')) {
        roots.forget(key)
      }
      if (open.get(key) === next) {
        return
      }
      open.delete(key)
      open.set(key, next)
      let evicted: string | undefined
      if (open.size > MAX_DISCLOSURES) {
        evicted = open.keys().next().value
        if (evicted !== undefined) {
          open.delete(evicted)
        }
      }
      notifyKey(key)
      if (evicted !== undefined && evicted !== key) {
        notifyKey(evicted)
      }
    },
    subscribeKey: (key: string, listener: () => void) => {
      let set = keyListeners.get(key)
      if (!set) {
        set = new Set()
        keyListeners.set(key, set)
      }
      set.add(listener)
      return () => {
        set.delete(listener)
        if (set.size === 0 && keyListeners.get(key) === set) {
          keyListeners.delete(key)
        }
      }
    },
    runScroll,
    roots,
    cards: createMobileNativeChatOpenCards()
  }

  return { scopeKey, open, runScroll, roots, store }
}

export function useMobileNativeChatDisclosures(scopeKey: string): MobileNativeChatDisclosureStore {
  // One view serves every tab, so each chat keeps what the reader opened, under the run keys this view gave it.
  const [kept] = useState<KeptDisclosures>(() => new Map())
  const [state, setState] = useState(() => chatDisclosuresOf(kept, scopeKey))
  if (state.scopeKey !== scopeKey) {
    setState(chatDisclosuresOf(kept, scopeKey))
  }
  const { open, runScroll, roots, store } = state
  useLayoutEffect(() => () => roots.dispose(), [roots])
  useLayoutEffect(() => {
    setBoundedScopeCacheEntry(kept, state.scopeKey, { open, runScroll }, MAX_CACHED_TRANSCRIPTS)
  }, [kept, state.scopeKey, open, runScroll])
  return store
}

export function useMobileNativeChatDisclosure(
  key: string | undefined,
  initialOpen: boolean
): [boolean, (next: boolean) => void] {
  const store = useContext(MobileNativeChatDisclosureContext)
  const [local, setLocal] = useState({ key, initialOpen, open: initialOpen })
  const localOpen =
    local.key === key && local.initialOpen === initialOpen ? local.open : initialOpen
  const subscribe = useCallback(
    (onChange: () => void) =>
      key !== undefined && store?.subscribeKey
        ? store.subscribeKey(key, onChange)
        : subscribeToNothing(),
    [key, store]
  )
  const read = useCallback(
    () => (key !== undefined && store ? store.read(key) : undefined),
    [key, store]
  )
  const stored = useSyncExternalStore(subscribe, read, read)
  const open = key !== undefined && store ? (stored ?? localOpen) : localOpen
  const write = store?.write
  const setOpen = useCallback(
    (next: boolean) => {
      setLocal({ key, initialOpen, open: next })
      if (key !== undefined && write) {
        write(key, next)
      }
    },
    [initialOpen, key, write]
  )
  return [open, setOpen]
}
