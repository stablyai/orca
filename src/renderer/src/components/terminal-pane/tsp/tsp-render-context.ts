import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore
} from 'react'
import type {
  TspDocNode,
  TspDocumentView,
  TspHostSessionView,
  TspInteractionEvent
} from '../../../../../shared/tsp/tsp-document-contract'
import { readRecord } from '../../../../../shared/tsp/tsp-prop-readers'
import type { TspElementMap } from './tsp-element-types'

export type TspRenderContextValue = {
  readonly session: TspHostSessionView
  readonly surfaceId: string
  readonly document: TspDocumentView
  /** A closed surface stays drawn but sends nothing. */
  readonly readOnly: boolean
  /** Kind → component; injected so element modules can render children without importing the registry. */
  readonly elements: TspElementMap
}

export const TspRenderContext = createContext<TspRenderContextValue | null>(null)

export function useTspRenderContext(): TspRenderContextValue {
  const value = useContext(TspRenderContext)
  if (!value) {
    throw new Error('TSP elements render only inside a TspRenderContext provider')
  }
  return value
}

const NO_SUBSCRIPTION = (): (() => void) => () => {}

export function useTspNode(id: string | undefined): TspDocNode | undefined {
  const { document } = useTspRenderContext()
  const subscribe = useCallback(
    (listener: () => void) => (id ? document.subscribeNode(id, listener) : NO_SUBSCRIPTION()),
    [document, id]
  )
  return useSyncExternalStore(subscribe, () => (id ? document.getNode(id) : undefined))
}

export function useTspFocusId(): string | null {
  const { document } = useTspRenderContext()
  return useSyncExternalStore(
    useCallback((listener: () => void) => document.subscribeFocus(listener), [document]),
    () => document.getFocusId()
  )
}

/** Sends an interaction event for this surface; a no-op on read-only surfaces. */
export function useTspDispatch(): (event: TspInteractionEvent) => void {
  const { session, surfaceId, readOnly } = useTspRenderContext()
  return useCallback(
    (event: TspInteractionEvent) => {
      if (!readOnly) {
        session.dispatch(surfaceId, event)
      }
    },
    [session, surfaceId, readOnly]
  )
}

/** Object URL for a blob the program uploaded; undefined until it arrives. */
export function useTspBlobUrl(blobId: string | undefined): string | undefined {
  const { session } = useTspRenderContext()
  const blob = useSyncExternalStore(
    useCallback((listener: () => void) => session.subscribeBlobs(listener), [session]),
    () => (blobId ? session.getBlob(blobId) : undefined)
  )
  const [url, setUrl] = useState<string | undefined>(undefined)
  useEffect(() => {
    if (!blob) {
      setUrl(undefined)
      return
    }
    const next = URL.createObjectURL(new Blob([blob.bytes.slice()], { type: blob.mime }))
    setUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [blob])
  return url
}

/** Milliseconds since the age origin of `ageKey` (`age`, or a record prop like `stats` holding one), ticking once a second while mounted. */
export function useTspElapsedMs(node: TspDocNode, ageKey = 'age', frozen = false): number {
  const holder = ageKey === 'age' ? node.props : readRecord(node.props, ageKey)
  const age = holder?.age
  const origin =
    (node.ageOrigins[ageKey] ?? node.receivedAt) -
    (typeof age === 'number' && Number.isFinite(age) ? age : 0)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (frozen) {
      return
    }
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [frozen])
  return Math.max(0, now - origin)
}
