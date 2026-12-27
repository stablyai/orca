import { createHash } from 'node:crypto'
import { isPartsNode, type PartsNode } from './profile-state-parts-tree'

const HASH_CHUNK_CHARS = 16_384

/** Streams canonical JSON from live `node.children`, bypassing cached `keys`, `chunkBuffers`, and checkpoints. */
export function hashPartsTreeUncached(root: PartsNode): string {
  const hash = createHash('sha256')
  let buffer = ''
  const flush = (): void => {
    if (buffer.length > 0) {
      hash.update(buffer, 'utf8')
      buffer = ''
    }
  }
  const append = (text: string): void => {
    buffer += text
    if (buffer.length >= HASH_CHUNK_CHARS) {
      flush()
    }
  }
  const visit = (node: PartsNode): void => {
    const keys = Object.keys(node.children)
    if (keys.length === 0) {
      append('{}')
      return
    }
    append('{')
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!
      if (i > 0) {
        append(',')
      }
      append(`${JSON.stringify(key)}:`)
      const child = node.children[key]!
      if (isPartsNode(child)) {
        visit(child)
      } else {
        append(child.payload)
      }
    }
    append('}')
  }
  visit(root)
  flush()
  return hash.digest('hex')
}

/** Serializes canonical JSON from live `node.children`, bypassing all cached keys and chunk buffers. */
export function serializePartsTreeUncached(root: PartsNode): string {
  const chunks: string[] = []
  const visit = (node: PartsNode): void => {
    const keys = Object.keys(node.children)
    if (keys.length === 0) {
      chunks.push('{}')
      return
    }
    chunks.push('{')
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!
      if (i > 0) {
        chunks.push(',')
      }
      chunks.push(`${JSON.stringify(key)}:`)
      const child = node.children[key]!
      if (isPartsNode(child)) {
        visit(child)
      } else {
        chunks.push(child.payload)
      }
    }
    chunks.push('}')
  }
  visit(root)
  return chunks.join('')
}
