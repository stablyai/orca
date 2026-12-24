export type SelectionEnds = {
  fromNode: Node | null
  fromOffset: number
  toNode: Node | null
  toOffset: number
}

/** Where a selection's ends sit; an end inside a diff card is read from its shadow tree, since the document shows only the host. */
export function readSelectionEnds(): SelectionEnds | null {
  const selection = document.getSelection()
  if (!selection) {
    return null
  }
  const anchorRoot = openShadowRootAt(selection.anchorNode, selection.anchorOffset)
  const focusRoot = openShadowRootAt(selection.focusNode, selection.focusOffset)
  const composed =
    (anchorRoot || focusRoot) && typeof selection.getComposedRanges === 'function'
      ? selection.getComposedRanges({
          shadowRoots: [anchorRoot, focusRoot].filter((root) => root !== null)
        })[0]
      : undefined
  return composed
    ? {
        fromNode: composed.startContainer,
        fromOffset: composed.startOffset,
        toNode: composed.endContainer,
        toOffset: composed.endOffset
      }
    : {
        fromNode: selection.anchorNode,
        fromOffset: selection.anchorOffset,
        toNode: selection.focusNode,
        toOffset: selection.focusOffset
      }
}

// Chromium re-scopes an end inside an open shadow root to its host's index in the host's parent.
function openShadowRootAt(node: Node | null, offset: number): ShadowRoot | null {
  const child = node?.childNodes[offset]
  return child instanceof Element ? child.shadowRoot : null
}

export function isSameSelection(a: SelectionEnds | null, b: SelectionEnds | null): boolean {
  return (
    a?.fromNode === b?.fromNode &&
    a?.fromOffset === b?.fromOffset &&
    a?.toNode === b?.toNode &&
    a?.toOffset === b?.toOffset
  )
}
