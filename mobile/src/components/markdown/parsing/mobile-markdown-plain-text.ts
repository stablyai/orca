import type {
  FootnoteReference,
  Image,
  ImageReference,
  Link,
  LinkReference,
  Nodes,
  PhrasingContent
} from 'mdast'

export function pushText(nodes: PhrasingContent[], value: string): void {
  if (!value) {
    return
  }
  const previous = nodes.at(-1)
  if (previous?.type === 'text') {
    previous.value += value
  } else {
    nodes.push({ type: 'text', value })
  }
}

/** The text a node draws, as mdast-util-to-string reads it. */
export function plainText(node: Nodes): string {
  if ('value' in node) {
    return node.value
  }
  if (node.type === 'image') {
    return node.alt ?? ''
  }
  return 'children' in node ? node.children.map(plainText).join('') : ''
}

/** The text an inline span draws as its label, in place of its children. */
export function inlineLabel(
  node: Image | FootnoteReference | Link | LinkReference | ImageReference
): string {
  switch (node.type) {
    case 'image':
      return node.alt || 'image'
    case 'footnoteReference':
      return node.label ?? node.identifier
    default:
      return plainText(node)
  }
}
