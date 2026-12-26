import type { Root } from 'mdast'
import { visit } from 'unist-util-visit'

// GitLab's grammar: `#id`, `.class` and `key=value` between braces. A malformed list stays text.
const ATTRIBUTE_LISTS =
  /^(?:\{\s*(?:(?:[#.][\w:.%-]+|[a-z_:][\w:.-]*=(?:"(?:\\.|[^"\\])*"|[^\s"'=<>`}]+))(?=[\s}])\s*)*\})+/i

/** Drops the `{width=600 height=400}` GitLab adds after a pasted image and never shows. */
export function remarkGitLabImageAttributes(): (tree: Root) => void {
  return (tree) =>
    visit(tree, 'text', (node, index, parent) => {
      const previous = index ? parent?.children[index - 1]?.type : undefined
      if (previous === 'image' || previous === 'imageReference') {
        node.value = node.value.replace(ATTRIBUTE_LISTS, '')
      }
    })
}
