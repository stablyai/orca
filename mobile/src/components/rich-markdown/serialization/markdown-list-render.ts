import { openingFence } from './markdown-code-fence'
import {
  BARE_MARKER_ATTRIBUTE,
  BLANK_BEFORE_ATTRIBUTE,
  ITEM_BLOCKS_ATTRIBUTE,
  LIST_RUN_ATTRIBUTE,
  renderInline,
  SOURCE_BREAK_ATTRIBUTE,
  WRAP_INDENT_ATTRIBUTE
} from './markdown-inline-render'
import {
  SETEXT_UNDERLINE,
  startsItemBlock,
  isBlockStart,
  isBlocksAfterList,
  listKind,
  listLineText,
  type ListBlockLine,
  type ListChild,
  type ParsedListItem
} from './markdown-list-parse'
import type { RichMarkdownEditorScope } from '../document/document-scope'

// An item's blocks stay tight unless the author left space above them.
export function markListBlock(
  block: string,
  lines: string[],
  start: number,
  previous?: string
): string {
  const line = lines[start] ?? ''
  const needsGap = !block.startsWith('<p>') || (previous && /^<(pre|hr|h[1-6])\b/.test(previous))
  const blank = needsGap && lines[start - 1]?.trim() === '' ? ` ${BLANK_BEFORE_ATTRIBUTE}=""` : ''
  const extra = /^<(?:blockquote|table|h[1-6](?! data-setext)|hr|pre)\b/.test(block)
    ? line.match(/^ {1,3}(?! )/)?.[0]
    : ''
  const indent = extra ? ` data-block-indent="${extra}"` : ''
  const rule = block === '<hr />' ? ` data-rule="${line.trim()}"` : ''
  return block.replace(/^<([a-z0-9]+)\b/, `<$1${blank}${indent}${rule}`)
}

/** An item's inline markup, its source line breaks and `<br>` tags marked so each saves as written. */
export function renderItemInline(markdown: string, wrapIndent = 0): string {
  return renderInline(markdown, true)
    .replaceAll('<br />', `<br ${SOURCE_BREAK_ATTRIBUTE}="" />`)
    .replace(/\n/g, `<br ${WRAP_INDENT_ATTRIBUTE}="${wrapIndent}" />`)
}

// The leading lines stay one inline paragraph so block syntax on the marker line (`- # Title`) reads as text.
function itemContent(
  item: ParsedListItem,
  renderBlocks: (markdown: ListBlockLine[]) => string
): string {
  if (item.blockSource === undefined) {
    return `<p>${renderItemInline(item.text, item.wrapIndent)}</p>`
  }
  const lines = item.blockSource.map(listLineText)
  let lead = 0
  while (lead < lines.length && lines[lead]?.trim() && !openingFence(lines[lead] ?? '')) {
    if (
      lead > 0 &&
      typeof item.blockSource[lead] === 'string' &&
      startsItemBlock(lines[lead]!, lines[lead + 1] ?? '', true)
    ) {
      if (SETEXT_UNDERLINE.test(lines[lead]!) && !isBlockStart(lines[0]!)) {
        lead = 0
      }
      break
    }
    lead += 1
  }
  const paragraph = lines.slice(0, lead).join('\n')
  return (
    (paragraph ? `<p>${renderItemInline(paragraph)}</p>` : '') +
    renderBlocks(item.blockSource.slice(lead))
  )
}

// Render one list per same-kind run; disable task checkboxes under read-only surface or user toggles would go unrecorded.
// Adjacent runs share an ID within their parent so saving and renumbering can rejoin them.
export function renderListItems(
  scope: RichMarkdownEditorScope,
  items: ListChild[],
  renderBlocks: (markdown: ListBlockLine[]) => string,
  listId?: number
): string {
  const html: string[] = []
  let run = ''
  let index = 0
  while (index < items.length) {
    const first = items[index]!
    if (isBlocksAfterList(first)) {
      html.push(renderBlocks(first.blocksAfterList))
      index += 1
      continue
    }
    const kind = listKind(first)
    const group: ParsedListItem[] = []
    let entry = items[index]
    while (entry && !isBlocksAfterList(entry) && listKind(entry) === kind) {
      group.push(entry)
      index += 1
      entry = items[index]
    }
    if (listId !== undefined && !html.length && index < items.length) {
      run = ` ${LIST_RUN_ATTRIBUTE}="${listId}"`
    }
    const tag = kind === 'ol' ? 'ol' : 'ul'
    const attrs =
      kind === 'task'
        ? ' data-type="taskList"'
        : kind === 'ol' && group[0]!.orderedNumber !== null
          ? ` start="${group[0]!.orderedNumber}"`
          : ''
    const repeated =
      first.orderedNumber !== null &&
      group.length > 1 &&
      group.every((item) => item.orderedNumber === first.orderedNumber)
    const rendered = group
      .map((item, position) => {
        const children = item.children.length
          ? renderListItems(scope, item.children, renderBlocks, position)
          : ''
        const holdsBlocks = item.blockSource !== undefined || item.children.some(isBlocksAfterList)
        const previous = group[position - 1]?.orderedNumber
        const reset =
          item.orderedNumber !== null && previous != null && item.orderedNumber <= previous
        const blockAttrs =
          (repeated || reset ? ` data-list-reset="${scope.nextListReset++}"` : '') +
          (holdsBlocks ? ` ${ITEM_BLOCKS_ATTRIBUTE}=""` : '') +
          (item.blankBefore ? ` ${BLANK_BEFORE_ATTRIBUTE}=""` : '') +
          (item.bareMarker ? ` ${BARE_MARKER_ATTRIBUTE}=""` : '')
        if (kind === 'task') {
          const checked = item.task === true
          const numberAttr =
            item.orderedNumber === null ? '' : ` data-list-number="${item.orderedNumber}"`
          return (
            `<li data-checked="${String(checked)}"${numberAttr}${blockAttrs}><label contenteditable="false">` +
            `<input type="checkbox" ${checked ? 'checked ' : ''}${scope.editable ? '' : 'disabled '}/>` +
            `</label><div>${itemContent(item, renderBlocks)}${children}</div></li>`
          )
        }
        const orderedAttrs =
          kind === 'ol' && item.orderedNumber !== null
            ? ` value="${item.orderedNumber}" data-list-number="${item.orderedNumber}"`
            : ''
        return `<li${orderedAttrs}${blockAttrs}>${itemContent(item, renderBlocks)}${children}</li>`
      })
      .join('')
    const extra = first.extraIndent ? ` data-block-indent="${' '.repeat(first.extraIndent)}"` : ''
    html.push(`<${tag}${attrs}${run}${extra}>${rendered}</${tag}>`)
  }
  return html.join('')
}
