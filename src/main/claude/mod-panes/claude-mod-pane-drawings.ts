import type { AgentSessionModPaneOperation } from '#shared/agent-session/mod-panes/agent-session-mod-panes'
import { isPlainRecord } from '#shared/validation/plain-record'

export type ClaudeModPaneRender = Extract<AgentSessionModPaneOperation, { action: 'render' }>

type Element = { handle: number; path: string; looks: string }

// A few readers' newest: each asks again whenever the pane changes.
const MAX_DRAWINGS = 6

function elementsOf(node: unknown, path: string, into: Element[]): Element[] {
  if (Array.isArray(node)) {
    node.forEach((child, index) => elementsOf(child, `${path}.${index}`, into))
  } else if (isPlainRecord(node)) {
    const { press, children, ...own } = node
    if (isPlainRecord(press) && typeof press.handle === 'number') {
      const looks = JSON.stringify([own, press.plugin, children], (key, value: unknown) =>
        key === 'press' ? undefined : value
      )
      into.push({ handle: press.handle, path, looks })
    }
    elementsOf(children, path, into)
  }
  return into
}

/** The agent keeps handles for a pane's newest drawing only, though several readers show it. This
 *  finds the element an older handle was on in a newer drawing. */
export class ClaudeModPaneDrawings {
  private drawings: { render: ClaudeModPaneRender; tree: unknown }[] = []

  add(render: ClaudeModPaneRender, tree: unknown): void {
    this.drawings = [...this.drawings, { render, tree }].slice(-MAX_DRAWINGS)
  }

  /** How to draw again what `handle` is in, and the same element's handle there: null when it moved
   *  or looks different, so nothing else is pressed in its place. */
  find(
    handle: number
  ): { render: ClaudeModPaneRender; handleIn: (tree: unknown) => number | null } | null {
    for (const { render, tree } of this.drawings.toReversed()) {
      const was = elementsOf(tree, '', []).find((element) => element.handle === handle)
      if (was) {
        return {
          render,
          handleIn: (next) =>
            elementsOf(next, '', []).find(
              (element) => element.path === was.path && element.looks === was.looks
            )?.handle ?? null
        }
      }
    }
    return null
  }
}
