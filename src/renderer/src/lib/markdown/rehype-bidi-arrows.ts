import type { Element, ElementContent, Root } from 'hast'
import { textSlicePosition as positionOf } from './hast-text-position'
import { RTL_LETTER_PATTERN } from '../../../../shared/text/first-strong-text-direction'

const PROSE_TAGS = new Set(['p', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'th', 'td', 'summary'])
const LITERAL_TAGS = new Set(['pre', 'code', 'kbd', 'samp', 'math', 'svg', 'script', 'style'])
const FORWARD_ARROW = '→⇒⟶➡➜➔▸▶►‣➤➙➞➝➛⮕'
const BACKWARD_ARROW = '←⇐⟵⬅◂◀◄'
const TWO_WAY_ARROW = '↔⇔⟷'
// Guillemets stay out: Persian uses « » as quotation marks.
const ARROW_PATTERN = `(?:->|=>|[${FORWARD_ARROW}${BACKWARD_ARROW}${TWO_WAY_ARROW}])`
const HORIZONTAL_ARROW = new RegExp(ARROW_PATTERN, 'u')
const ARROW_SPLIT = new RegExp(`(${ARROW_PATTERN})`, 'u')
const FORWARD_ARROW_PATTERN = new RegExp(`^(?:->|=>|[${FORWARD_ARROW}])$`, 'u')

function proseText(node: ElementContent): string {
  if (node.type === 'text') {
    return node.value
  }
  if (node.type !== 'element' || LITERAL_TAGS.has(node.tagName) || isList(node)) {
    return ''
  }
  return node.children.map(proseText).join('')
}

function isGeneratedRun(node: Element): boolean {
  const classes = node.properties?.className
  return (
    Array.isArray(classes) && (classes.includes('bidi-ltr-run') || classes.includes('bidi-arrow'))
  )
}

function isNativeChatFileLink(node: Element): boolean {
  const href = node.properties?.href
  return (
    node.tagName === 'a' && typeof href === 'string' && href.startsWith('#orca-native-chat-file')
  )
}

function isList(node: Element): boolean {
  return node.tagName === 'ul' || node.tagName === 'ol'
}

function wrapArrows(node: Element): void {
  const children: ElementContent[] = []
  for (const child of node.children) {
    if (child.type === 'element') {
      if (
        !LITERAL_TAGS.has(child.tagName) &&
        !isList(child) &&
        !isGeneratedRun(child) &&
        !isNativeChatFileLink(child)
      ) {
        wrapArrows(child)
      }
      children.push(child)
    } else if (child.type === 'text' && HORIZONTAL_ARROW.test(child.value)) {
      let offset = 0
      for (const part of child.value.split(ARROW_SPLIT)) {
        if (!part) {
          continue
        }
        const at = positionOf(child, offset, part.length)
        offset += part.length
        const text = (): ElementContent => ({
          type: 'text',
          value: part,
          ...(at ? { position: at } : {})
        })
        children.push(
          HORIZONTAL_ARROW.test(part)
            ? {
                type: 'element',
                tagName: 'span',
                properties: { className: ['bidi-arrow'] },
                children: [
                  FORWARD_ARROW_PATTERN.test(part)
                    ? {
                        type: 'element',
                        tagName: 'span',
                        properties: { className: ['bidi-arrow-forward'] },
                        children: [text()]
                      }
                    : text()
                ]
              }
            : text()
        )
      }
    } else {
      children.push(child)
    }
  }
  node.children = children
}

/** In Persian prose an arrow joins Latin words in reading order; a strong right-to-left mark keeps
 *  neighbouring Latin runs from fusing into one left-to-right run that reads backwards. Right-pointing
 *  arrows are mirrored (CSS) so they point along that right-to-left reading. */
export function rehypeBidiArrows(): (tree: Root) => void {
  return (tree) => {
    function visit(node: Root | Element): void {
      if (node.type === 'element') {
        if (LITERAL_TAGS.has(node.tagName)) {
          return
        }
        if (PROSE_TAGS.has(node.tagName) && RTL_LETTER_PATTERN.test(proseText(node))) {
          wrapArrows(node)
        }
      }
      for (const child of node.children) {
        if (child.type === 'element') {
          visit(child)
        }
      }
    }
    visit(tree)
  }
}
