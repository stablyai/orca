import { memo } from 'react'
import type { TspDocNode } from '../../../../../shared/tsp/tsp-document-contract'
import { readBoolean, readText } from '../../../../../shared/tsp/tsp-prop-readers'
import { TspRichText } from './TspRichText'
import { useTspNode, useTspRenderContext } from './tsp-render-context'

/** Draws one node by id, re-rendering only when that node object changes. */
export const TspNodeView = memo(function TspNodeView({
  id
}: {
  id: string
}): React.JSX.Element | null {
  const node = useTspNode(id)
  const { elements } = useTspRenderContext()
  if (!node || readBoolean(node.props, 'hidden') === true) {
    return null
  }
  // Own keys only: a program-sent kind like `__proto__` must not reach Object.prototype.
  const Element = Object.hasOwn(elements, node.kind) ? elements[node.kind] : TspFallbackElement
  return <Element node={node} />
})

export function TspChildren({ node }: { node: TspDocNode }): React.JSX.Element {
  return (
    <>
      {node.children.map((childId) => (
        <TspNodeView key={childId} id={childId} />
      ))}
    </>
  )
}

/** Kinds Orca does not draw yet: their text, then their children, so nothing a program sends is lost. */
function TspFallbackElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const spans = readText(node.props, 'text')
  return (
    <div className="flex min-w-0 flex-col" data-tsp-id={node.id} data-tsp-kind={node.kind}>
      {spans.length > 0 ? <TspRichText spans={spans} /> : null}
      <TspChildren node={node} />
    </div>
  )
}
