import React from 'react'
export function markdownChildText(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node)
  }
  if (Array.isArray(node)) {
    return node.map(markdownChildText).join('')
  }
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return markdownChildText(node.props.children)
  }
  return ''
}
