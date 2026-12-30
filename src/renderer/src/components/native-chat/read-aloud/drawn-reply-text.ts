import type { Nodes } from 'hast'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { unified } from 'unified'
import {
  chatMarkdownRehypePlugins,
  chatMarkdownRemarkPlugins
} from '#shared/markdown/chat-markdown-pipeline'
import { boundUnclosedHtmlComments } from '#shared/markdown/markdown-html-comment-guard'
import { remarkNativeChatListItemNumbers } from '../markdown/native-chat-markdown-list-item-numbers'

export type DrawnText = { text: string; isCode: boolean }

const BLOCKS = new Set('p li h1 h2 h3 h4 h5 h6 blockquote summary div dt dd'.split(' '))
const UNREAD = new Set('pre table del'.split(' '))

let processor: ReturnType<typeof createProcessor> | undefined
function createProcessor() {
  return unified()
    .use(remarkParse)
    .use(chatMarkdownRemarkPlugins)
    .use(remarkNativeChatListItemNumbers)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(chatMarkdownRehypePlugins)
}

/**
 * The text of each paragraph, heading and list item, parsed as the transcript draws it. Leaves out code
 * blocks, tables, struck text and footnotes. Marks come first: "1: ", "warning: ", and ☑ or ☐ for a task.
 */
export function drawnReplyText(markdown: string): DrawnText[][] {
  processor ??= createProcessor()
  const source = boundUnclosedHtmlComments(markdown)
  const blocks: DrawnText[][] = [[]]
  // Waits for the item's first words, which can sit in a paragraph of their own.
  let mark = ''

  const visit = (node: Nodes, isCode: boolean): void => {
    if (node.type === 'text') {
      const hasWords = node.value.trim() !== ''
      blocks.at(-1)?.push({ text: hasWords ? mark + node.value : node.value, isCode })
      mark = hasWords ? '' : mark
      return
    }
    if (node.type !== 'element') {
      return
    }
    const { tagName, properties, children } = node
    if (UNREAD.has(tagName) || 'dataFootnoteRef' in properties || 'dataFootnotes' in properties) {
      return
    }
    if (tagName === 'br') {
      blocks.at(-1)?.push({ text: '\n', isCode })
    } else if (tagName === 'input') {
      mark += properties.checked ? '☑ ' : '☐ '
    } else if (typeof properties.dataCallout === 'string') {
      mark = `${properties.dataCallout}: `
    }
    const isBlock = BLOCKS.has(tagName)
    if (isBlock) {
      blocks.push([])
    }
    let number = Number(properties.start ?? 1)
    for (const child of children) {
      if (tagName === 'ol' && child.type === 'element') {
        number = Number(child.properties.value ?? number)
        mark += `${number}: `
        number += 1
      }
      visit(child, isCode || tagName === 'code')
    }
    if (isBlock) {
      blocks.push([])
    }
    // An item with nothing to read takes its mark with it.
    if (tagName === 'li' || tagName === 'blockquote') {
      mark = ''
    }
  }
  const { children } = processor.runSync(processor.parse(source), source)
  children.forEach((child) => visit(child, false))
  return blocks
}
