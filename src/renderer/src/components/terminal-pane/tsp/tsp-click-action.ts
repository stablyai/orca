// A node's `actions` prop: built-ins the host runs itself, anything else becomes an `action` event.
import { useCallback } from 'react'
import type { TspDocNode } from '../../../../../shared/tsp/tsp-document-contract'
import {
  readRecord,
  readString,
  readText,
  spansToPlainText
} from '../../../../../shared/tsp/tsp-prop-readers'
import { useTspDispatch, useTspRenderContext } from './tsp-render-context'

export type TspPointerAction = 'click' | 'dblclick' | 'outside'

export function readTspNodeAction(node: TspDocNode, which: TspPointerAction): string | undefined {
  const actions = readRecord(node.props, 'actions')
  return actions ? readString(actions, which) : undefined
}

/** Runs `act` for `node`: `copy` and `open` stay in the host, the rest go to the program; nothing runs once the surface is closed. */
export function useTspRunAction(node: TspDocNode): (act: string) => void {
  const dispatch = useTspDispatch()
  const { readOnly, openLink } = useTspRenderContext()
  return useCallback(
    (act: string) => {
      if (readOnly) {
        return
      }
      if (act === 'copy') {
        const text = spansToPlainText(readText(node.props, 'text'))
        void navigator.clipboard?.writeText(text || spansToPlainText(readText(node.props, 'spans')))
        return
      }
      const href = readString(node.props, 'href')
      if (act === 'open' && href) {
        openLink(href)
        return
      }
      // A custom act written `a=b` travels as act `a`, value `b`.
      const split = act.indexOf('=')
      if (split > 0) {
        dispatch({
          ev: 'action',
          id: node.id,
          act: act.slice(0, split),
          value: act.slice(split + 1)
        })
        return
      }
      dispatch({ ev: 'action', id: node.id, act })
    },
    [dispatch, node, openLink, readOnly]
  )
}

/** Keeps keyboard focus in the terminal when a pointer presses a TSP control. */
export function keepTerminalFocus(event: React.MouseEvent): void {
  event.preventDefault()
}
