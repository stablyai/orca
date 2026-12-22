// Store disclosures above recycled transcript rows so opened tools remain open when rows remount.

import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { setBoundedScopeCacheEntry } from '../../../../../../src/shared/native-chat/input/composer/native-chat-scope-cache'
import { MobileNativeChatScrollRoots } from './mobile-native-chat-scroll-roots'
import { MAX_CACHED_TRANSCRIPTS } from '../persistence/mobile-native-chat-transcript-cache'
import type { MobileNativeChatRootPosition } from './mobile-native-chat-scroll-root-handle'

export type MobileNativeChatDisclosureStore = {
  read: (key: string) => boolean | undefined
  write: (key: string, open: boolean) => void
  subscribeKey?: (key: string, listener: () => void) => () => void
  subscribeVersion?: (listener: () => void) => () => void
  getVersion?: () => number
  releaseFollow?: () => void
  roots: MobileNativeChatScrollRoots
}

export const MobileNativeChatDisclosureContext =
  createContext<MobileNativeChatDisclosureStore | null>(null)

/** The transcript row a Markdown body draws in, so reader choices inside it outlive the row's mount. */
export const MobileNativeChatMarkdownRowKeyContext = createContext<string | undefined>(undefined)

export const MAX_DISCLOSURES = 512

type ScopedDisclosures = {
  scopeKey: string
  open: Map<string, boolean>
  scrollPositions: Map<string, MobileNativeChatRootPosition>
  roots: MobileNativeChatScrollRoots
  store: MobileNativeChatDisclosureStore
}

type KeptDisclosures = Map<
  string,
  { open: Map<string, boolean>; scrollPositions: Map<string, MobileNativeChatRootPosition> }
>

function chatDisclosuresOf(
  kept: KeptDisclosures,
  scopeKey: string,
  releaseFollow: () => void
): ScopedDisclosures {
  const chat = kept.get(scopeKey)
  const open = chat?.open ?? new Map<string, boolean>()
  const scrollPositions = chat?.scrollPositions ?? new Map<string, MobileNativeChatRootPosition>()
  const roots = new MobileNativeChatScrollRoots(scrollPositions, MAX_DISCLOSURES)
  const keyListeners = new Map<string, Set<() => void>>()
  const versionListeners = new Set<() => void>()
  let version = 0

  const notifyKey = (key: string) => {
    keyListeners.get(key)?.forEach((listener) => listener())
  }

  const store: MobileNativeChatDisclosureStore = {
    read: (key: string) => open.get(key),
    write: (key: string, next: boolean) => {
      if (!next) {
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
      version += 1
      notifyKey(key)
      if (evicted !== undefined && evicted !== key) {
        notifyKey(evicted)
      }
      versionListeners.forEach((listener) => listener())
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
    subscribeVersion: (listener: () => void) => {
      versionListeners.add(listener)
      return () => {
        versionListeners.delete(listener)
      }
    },
    getVersion: () => version,
    releaseFollow,
    roots
  }

  return { scopeKey, open, scrollPositions, roots, store }
}

const NEVER_SUBSCRIBE = (): (() => void) => () => {}

export function useMobileNativeChatDisclosures(
  scopeKey: string,
  releaseFollow?: () => void
): MobileNativeChatDisclosureStore {
  // One view serves every tab, so each chat keeps what the reader opened, under the run keys this view gave it.
  const releaseFollowRef = useRef(releaseFollow)
  useLayoutEffect(() => {
    releaseFollowRef.current = releaseFollow
  })
  const [onReleaseFollow] = useState(() => () => releaseFollowRef.current?.())
  const [kept] = useState<KeptDisclosures>(() => new Map())
  const [state, setState] = useState(() => chatDisclosuresOf(kept, scopeKey, onReleaseFollow))
  if (state.scopeKey !== scopeKey) {
    setState(chatDisclosuresOf(kept, scopeKey, onReleaseFollow))
  }
  const { open, scrollPositions, roots, store } = state
  useLayoutEffect(() => () => roots.dispose(), [roots])
  useLayoutEffect(() => {
    setBoundedScopeCacheEntry(
      kept,
      state.scopeKey,
      { open, scrollPositions },
      MAX_CACHED_TRANSCRIPTS
    )
  }, [kept, state.scopeKey, open, scrollPositions])
  return store
}

export function useMobileNativeChatDisclosure(
  key: string | undefined,
  initialOpen: boolean,
  releaseFollowOnOpen = false
): [boolean, (next: boolean) => void] {
  const store = useContext(MobileNativeChatDisclosureContext)
  const [local, setLocal] = useState({ key, initialOpen, open: initialOpen })
  const localOpen =
    local.key === key && local.initialOpen === initialOpen ? local.open : initialOpen
  const subscribe = useCallback(
    (onChange: () => void) =>
      key !== undefined && store?.subscribeKey
        ? store.subscribeKey(key, onChange)
        : NEVER_SUBSCRIBE(),
    [key, store]
  )
  const read = useCallback(
    () => (key !== undefined && store ? store.read(key) : undefined),
    [key, store]
  )
  const stored = useSyncExternalStore(subscribe, read, read)
  const open = key !== undefined && store ? (stored ?? localOpen) : localOpen
  const write = store?.write
  const releaseFollow = store?.releaseFollow
  const setOpen = useCallback(
    (next: boolean) => {
      if (next && !open && releaseFollowOnOpen) {
        releaseFollow?.()
      }
      setLocal({ key, initialOpen, open: next })
      if (key !== undefined && write) {
        write(key, next)
      }
    },
    [initialOpen, key, open, releaseFollow, releaseFollowOnOpen, write]
  )
  return [open, setOpen]
}
