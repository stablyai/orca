import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { ModPaneNode } from '../../../../../../shared/agent-session/mod-panes/tree/mod-pane-tree-model'
import { isRecord } from '../../../../../../shared/agent-session/mod-panes/tree/mod-pane-tree-props'
import { readModClientTree } from '../../../../../../shared/agent-session/mod-panes/tree/mod-pane-tree'
import type { ModClientModule } from './mod-client-modules'

export type ModClientView = { columns: number; rows: number; focused: boolean; still: boolean }

export type ModClientState = {
  tree: ModPaneNode | null
  pointer: boolean
  key: boolean
  fault: string | null
}

const EMPTY: ModClientState = { tree: null, pointer: false, key: false, fault: null }
const MAX_TREE_CHARS = 200_000

function parsed(text: unknown): unknown {
  if (typeof text !== 'string' || text.length > MAX_TREE_CHARS) {
    return undefined
  }
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function tell(frame: RefObject<HTMLIFrameElement | null>, message: Record<string, unknown>): void {
  // '*': the frame's origin is opaque, so no other target can name it.
  frame.current?.contentWindow?.postMessage(message, '*')
}

/** Runs one mini-app in its frame: what it draws, and how its region's input reaches it. */
export function useModClient({
  frame,
  module,
  plugin,
  props,
  view,
  onPost
}: {
  frame: RefObject<HTMLIFrameElement | null>
  module: ModClientModule | null
  plugin: string
  props: unknown
  /** Null until the region has been measured. */
  view: ModClientView | null
  onPost: (data: unknown) => void
}): ModClientState & { send: (kind: 'pointer' | 'key' | 'held', payload: unknown) => void } {
  const [state, setState] = useState(EMPTY)
  // Counts the frame's loads: a frame moved in the page starts over.
  const [loads, setLoads] = useState(0)
  const startedLoad = useRef(0)
  const latest = useRef({ props, onPost })
  useEffect(() => {
    latest.current = { props, onPost }
  })
  useLayoutEffect(() => {
    const onMessage = ({ data, source }: MessageEvent<unknown>): void => {
      if (source === null || source !== frame.current?.contentWindow || !isRecord(data)) {
        return
      }
      if (data.type === 'ready') {
        setLoads((count) => count + 1)
      } else if (data.type === 'tree') {
        const tree = readModClientTree(parsed(data.tree), plugin)
        setState({ tree, pointer: data.pointer === true, key: data.key === true, fault: null })
      } else if (data.type === 'post') {
        const posted = parsed(data.data)
        if (posted !== undefined) {
          latest.current.onPost(posted)
        }
      } else if (data.type === 'fault') {
        setState({ ...EMPTY, fault: String(data.reason).slice(0, 500) })
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [frame, plugin])
  useEffect(() => {
    if (loads === 0 || module === null || view === null) {
      return
    }
    if (startedLoad.current === loads) {
      tell(frame, { type: 'view', view })
      return
    }
    startedLoad.current = loads
    tell(frame, { type: 'start', ...module, props: latest.current.props, view })
  }, [frame, loads, module, view])
  useEffect(() => {
    if (startedLoad.current > 0) {
      tell(frame, { type: 'props', props })
    }
  }, [frame, props])
  const send = useCallback(
    (kind: 'pointer' | 'key' | 'held', payload: unknown) =>
      tell(frame, { type: 'event', kind, payload }),
    [frame]
  )
  return { ...state, send }
}
