// Test-only: render a fixed TSP tree with testing-library and record dispatched events.
import { act, render, type RenderResult } from '@testing-library/react'
import type { TspInteractionEvent } from '../../../../../shared/tsp/tsp-document-contract'
import { TspSurfaceDocument } from '../../../../../shared/tsp/tsp-surface-document'
import type { TspElementMap } from './tsp-element-types'
import { TspNodeView } from './TspNodeView'
import { TspRenderContext } from './tsp-render-context'
import { createStaticTspContext, type TspFixtureNode } from './TspStaticTree'

export type { TspFixtureNode }

const LIVE_SURFACE_ID = 's:live'
export type TspFixtureRender = RenderResult & { events: TspInteractionEvent[] }

/** Renders `root` with `elements`; `receivedAt` pins the clock that `age` props count from. */
export function renderTspFixture(
  root: TspFixtureNode,
  elements: TspElementMap,
  options: { receivedAt?: number; focusId?: string | null; readOnly?: boolean } = {}
): TspFixtureRender {
  const events: TspInteractionEvent[] = []
  const value = createStaticTspContext(root, elements, {
    ...options,
    onEvent: (event) => events.push(event)
  })
  const result = render(
    <TspRenderContext.Provider value={value}>
      <TspNodeView id={root.id} />
    </TspRenderContext.Provider>
  )
  return Object.assign(result, { events })
}

export type TspLiveFixtureRender = TspFixtureRender & {
  /** Applies one program frame to the drawn document; throws when the document rejects it. */
  frame: (ops: readonly unknown[]) => void
}

/** Like `renderTspFixture`, over a real document so frames re-render only the nodes they change. */
export function renderLiveTspFixture(
  root: TspFixtureNode,
  elements: TspElementMap
): TspLiveFixtureRender {
  const events: TspInteractionEvent[] = []
  const surface = new TspSurfaceDocument(LIVE_SURFACE_ID, 0)
  const frame = (ops: readonly unknown[]): void => {
    act(() => {
      const result = surface.applyFrame(ops, Date.now())
      if (!result.ok) {
        throw new Error(`frame rejected at op ${result.op}: ${result.error}`)
      }
    })
  }
  frame([['add', root.id, LIVE_SURFACE_ID, null, root]])
  const value = Object.assign(
    createStaticTspContext(root, elements, { onEvent: (event) => events.push(event) }),
    { document: surface }
  )
  const result = render(
    <TspRenderContext.Provider value={value}>
      <TspNodeView id={root.id} />
    </TspRenderContext.Provider>
  )
  return Object.assign(result, { events, frame })
}
