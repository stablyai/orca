import { useCallback, useEffect, useRef, useState } from 'react'
import type { ModPaneNode } from '../../../../../../shared/agent-session/mod-panes/tree/mod-pane-tree-model'
import { readModClientTree } from '../../../../../../shared/agent-session/mod-panes/tree/mod-pane-tree'
import type { ModClientHost } from './mod-client-host-context'
import type { ModClientModule } from './mod-client-modules'
import { openModClient, type ModClient } from './mod-client-realm'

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

/** Runs one mini-app: what it draws, and how its region's input reaches it. */
export function useModClient({
  act,
  module,
  plugin,
  hash,
  props,
  view,
  onPost
}: {
  act: ModClientHost['act']
  module: ModClientModule | null
  plugin: string
  hash: string
  props: unknown
  /** Null until the region has been measured. */
  view: ModClientView | null
  onPost: (data: unknown) => void
}): ModClientState & { send: (kind: 'pointer' | 'key' | 'held', payload: unknown) => void } {
  const [state, setState] = useState(EMPTY)
  const [client, setClient] = useState<ModClient | null>(null)
  const started = useRef<ModClient | null>(null)
  const latest = useRef({ props, onPost })
  useEffect(() => {
    latest.current = { props, onPost }
  })
  useEffect(() => {
    if (module === null) {
      return
    }
    const opened = openModClient({ act, plugin, hash, module }, (data) => {
      if (data.type === 'tree') {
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
    })
    setState(opened === null ? { ...EMPTY, fault: 'too many mods run mini-apps' } : EMPTY)
    setClient(opened)
    return () => opened?.close()
  }, [act, hash, module, plugin])
  useEffect(() => {
    if (client === null || module === null || view === null) {
      return
    }
    if (started.current === client) {
      client.tell({ type: 'view', view })
      return
    }
    started.current = client
    const { entry, component } = module
    client.tell({ type: 'start', entry, component, props: latest.current.props, view })
  }, [client, module, view])
  useEffect(() => {
    if (client !== null && started.current === client) {
      client.tell({ type: 'props', props })
    }
  }, [client, props])
  const send = useCallback(
    (kind: 'pointer' | 'key' | 'held', payload: unknown) =>
      client?.tell({ type: 'event', kind, payload }),
    [client]
  )
  return { ...state, send }
}
