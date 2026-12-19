// DOM props every TSP box shares: tooltip, accessible name, layout bounds, and its pointer actions.
import type { CSSProperties } from 'react'
import type { TspDocNode } from '../../../../../shared/tsp/tsp-document-contract'
import { readString } from '../../../../../shared/tsp/tsp-prop-readers'
import { keepTerminalFocus, readTspNodeAction, useTspRunAction } from './tsp-click-action'
import { tspBoxStyle } from './tsp-layout-styles'
import { tspStripGlyphs } from './tsp-named-icon'

export type TspBoxProps = {
  'data-tsp-id': string
  'data-tsp-kind': string
  'data-tsp-role'?: string
  title?: string
  'aria-label'?: string
  style?: CSSProperties
  onClick?: (event: React.MouseEvent) => void
  onDoubleClick?: (event: React.MouseEvent) => void
  onMouseDown?: (event: React.MouseEvent) => void
  /** Pointer cursor class when the node acts on click. */
  clickable: boolean
}

export function useTspBoxProps(node: TspDocNode): TspBoxProps {
  const run = useTspRunAction(node)
  const click = readTspNodeAction(node, 'click')
  const dblclick = readTspNodeAction(node, 'dblclick')
  const acts = click !== undefined || dblclick !== undefined
  return {
    'data-tsp-id': node.id,
    'data-tsp-kind': node.kind,
    'data-tsp-role': readString(node.props, 'role'),
    // Tooltips are plain strings: Nerd Font glyphs in them would draw as empty boxes.
    title: tspStripGlyphs(readString(node.props, 'title') ?? '') || undefined,
    'aria-label': tspStripGlyphs(readString(node.props, 'aria') ?? '') || undefined,
    style: tspBoxStyle(node.props),
    onClick: click
      ? (event) => {
          // A click inside a nested actionable node belongs to that node.
          event.stopPropagation()
          run(click)
        }
      : undefined,
    onDoubleClick: dblclick
      ? (event) => {
          event.stopPropagation()
          run(dblclick)
        }
      : undefined,
    onMouseDown: acts ? keepTerminalFocus : undefined,
    clickable: click !== undefined
  }
}

/** Spreads box props onto an element, minus the `clickable` flag. */
export function tspBoxDomProps({
  clickable: _clickable,
  ...dom
}: TspBoxProps): Omit<TspBoxProps, 'clickable'> {
  return dom
}
