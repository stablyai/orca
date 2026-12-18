// Test-only: render a fixed TSP tree with testing-library and record dispatched events.
import { render, type RenderResult } from '@testing-library/react'
import type { TspInteractionEvent } from '../../../../../shared/tsp/tsp-document-contract'
import type { TspElementMap } from './tsp-element-types'
import { TspNodeView } from './TspNodeView'
import { TspRenderContext } from './tsp-render-context'
import { createStaticTspContext, type TspFixtureNode } from './TspStaticTree'

export type { TspFixtureNode }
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
