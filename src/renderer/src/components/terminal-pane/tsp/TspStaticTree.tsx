// A fixed TSP node tree drawn without a program: component fixtures and element tests.
import { useMemo } from 'react'
import type {
  TspDocNode,
  TspDocumentView,
  TspHostSessionView,
  TspInteractionEvent
} from '../../../../../shared/tsp/tsp-document-contract'
import { stampTspAgeOrigins } from '../../../../../shared/tsp/tsp-age-origins'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { TspElementMap } from './tsp-element-types'
import { TspNodeView } from './TspNodeView'
import { TspRenderContext, type TspRenderContextValue } from './tsp-render-context'
import type { TspOpenLink } from './tsp-pane-link-open'

export type TspFixtureNode = {
  id: string
  k: string
  p?: Record<string, unknown>
  c?: TspFixtureNode[]
}

const SURFACE_ID = 's:1'
const noSubscription = (): (() => void) => () => {}

/** Fixtures have no pane, so their links open in the active workspace. */
export const openTspFixtureLink: TspOpenLink = (url, event) =>
  openAppHttpLink(url, { event }) !== 'none'

function flatten(
  node: TspFixtureNode,
  parent: string | null,
  receivedAt: number,
  out: Map<string, TspDocNode>
): void {
  const props = node.p ?? {}
  out.set(node.id, {
    id: node.id,
    kind: node.k,
    props,
    children: (node.c ?? []).map((child) => child.id),
    parent,
    settled: false,
    receivedAt,
    ageOrigins: stampTspAgeOrigins({}, props, receivedAt)
  })
  for (const child of node.c ?? []) {
    flatten(child, node.id, receivedAt, out)
  }
}

export function createStaticTspContext(
  root: TspFixtureNode,
  elements: TspElementMap,
  options: {
    receivedAt?: number
    focusId?: string | null
    readOnly?: boolean
    onEvent?: (event: TspInteractionEvent) => void
  } = {}
): TspRenderContextValue {
  const nodes = new Map<string, TspDocNode>()
  flatten(root, null, options.receivedAt ?? Date.now(), nodes)
  const document: TspDocumentView = {
    surfaceId: SURFACE_ID,
    getNode: (id) => nodes.get(id),
    subscribeNode: noSubscription,
    getRegionId: (region) => (nodes.has(region) ? region : undefined),
    getFocusId: () => options.focusId ?? null,
    subscribeFocus: noSubscription,
    subscribeCommands: noSubscription
  }
  const session: TspHostSessionView = {
    getSurfaces: () => [{ id: SURFACE_ID, mode: 'inline', closed: false, suspended: false }],
    subscribeSurfaces: noSubscription,
    getDocument: () => document,
    getBlob: () => undefined,
    subscribeBlobs: noSubscription,
    dispatch: (_surfaceId, event) => options.onEvent?.(event)
  }
  return {
    session,
    surfaceId: SURFACE_ID,
    document,
    readOnly: options.readOnly ?? false,
    openLink: openTspFixtureLink,
    elements
  }
}

export function TspStaticTree({
  root,
  elements,
  focusId = null
}: {
  root: TspFixtureNode
  elements: TspElementMap
  focusId?: string | null
}): React.JSX.Element {
  const value = useMemo(
    () => createStaticTspContext(root, elements, { focusId }),
    [root, elements, focusId]
  )
  return (
    <TspRenderContext.Provider value={value}>
      <div className="bg-chat-canvas text-chat-foreground">
        <TspNodeView id={root.id} />
      </div>
    </TspRenderContext.Provider>
  )
}
