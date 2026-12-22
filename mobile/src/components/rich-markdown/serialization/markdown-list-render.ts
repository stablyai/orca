import { openingFence } from './markdown-code-fence'
import {
  BLANK_BEFORE_ATTRIBUTE,
  ITEM_BLOCKS_ATTRIBUTE,
  LIST_RUN_ATTRIBUTE,
  renderInline,
  SOURCE_BREAK_ATTRIBUTE,
  WRAP_INDENT_ATTRIBUTE
} from './markdown-inline-render'
import {
  isBlocksAfterList,
  listKind,
  startsItemBlock,
  type ListChild,
  type ParsedListItem
} from './markdown-list-parse'
import type { RichMarkdownEditorScope } from '../document/document-scope'

// Why: an item's blocks save tight to their neighbours unless a blank line stood there.
export function markBlankBesideCode(
  block: string,
  previous: string | undefined,
  lineAbove: string | undefined,
  line: string
): string {
  const besideBlock = [block, previous ?? '<p>'].some((html) => !/^<p[ >]/.test(html))
  // A `***` saves as `---`, which right under text would underline it as a heading.
  const starRule = block === '<hr />' && !line.includes('-')
  return besideBlock && (starRule || lineAbove?.trim() === '')
    ? block.replace(/^<\w+/, `$& ${BLANK_BEFORE_ATTRIBUTE}=""`)
    : block
}

/** An item's inline markup, its source line breaks and `<br>` tags marked so each saves as written. */
export function renderItemInline(markdown: string, wrapIndent = 0): string {
  return renderInline(markdown, true)
    .replaceAll('<br />', `<br ${SOURCE_BREAK_ATTRIBUTE}="" />`)
    .replace(/\n/g, `<br ${WRAP_INDENT_ATTRIBUTE}="${wrapIndent}" />`)
}

// The leading lines stay one inline paragraph so block syntax on the marker line (`- # Title`) reads as text.
function itemContent(item: ParsedListItem, renderBlocks: (markdown: string) => string): string {
  if (item.blockSource === undefined) {
    return `<p>${renderItemInline(item.text, item.wrapIndent)}</p>`
  }
  const lines = item.blockSource.split('\n')
  let lead = 0
  while (
    lines[lead]?.trim() &&
    !(lead
      ? startsItemBlock(lines[lead] ?? '', lines[lead + 1] ?? '')
      : openingFence(lines[0] ?? ''))
  ) {
    lead += 1
  }
  const paragraph = lines.slice(0, lead).join('\n')
  return (
    (paragraph ? `<p>${renderItemInline(paragraph)}</p>` : '') +
    renderBlocks(lines.slice(lead).join('\n'))
  )
}

// Render one list per same-kind run; disable task checkboxes under read-only surface or user toggles would go unrecorded.
// `sourceLine` ids a top-level list's runs so saving rejoins only runs split from that one list.
export function renderListItems(
  scope: RichMarkdownEditorScope,
  items: ListChild[],
  renderBlocks: (markdown: string) => string,
  sourceLine?: number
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
    if (sourceLine !== undefined && !html.length && index < items.length) {
      run = ` ${LIST_RUN_ATTRIBUTE}="${sourceLine}"`
    }
    const tag = kind === 'ol' ? 'ol' : 'ul'
    const attrs =
      kind === 'task'
        ? ' data-type="taskList"'
        : kind === 'ol' && group[0]!.orderedNumber !== null
          ? ` start="${group[0]!.orderedNumber}"`
          : ''
    const rendered = group
      .map((item) => {
        const children = item.children.length
          ? renderListItems(scope, item.children, renderBlocks)
          : ''
        const holdsBlocks = item.blockSource !== undefined || item.children.some(isBlocksAfterList)
        const blockAttrs =
          (holdsBlocks ? ` ${ITEM_BLOCKS_ATTRIBUTE}=""` : '') +
          (item.blankBefore ? ` ${BLANK_BEFORE_ATTRIBUTE}=""` : '')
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
    html.push(`<${tag}${attrs}${run}>${rendered}</${tag}>`)
  }
  return html.join('')
}
