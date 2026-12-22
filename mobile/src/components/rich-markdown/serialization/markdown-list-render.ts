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
  type ListChild,
  type ParsedListItem
} from './markdown-list-parse'
import type { RichMarkdownEditorScope } from '../document/document-scope'

// Why: an item's code block saves tight to its neighbours unless a blank line stood there.
export function markBlankBesideCode(
  block: string,
  previous: string | undefined,
  lineAbove: string | undefined
): string {
  const besideCode = block.startsWith('<pre ') || previous?.startsWith('<pre ')
  return besideCode && lineAbove?.trim() === ''
    ? block.replace(/^<(pre|p)\b/, `<$1 ${BLANK_BEFORE_ATTRIBUTE}=""`)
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
  while (lead < lines.length && lines[lead]?.trim() && !openingFence(lines[lead] ?? '')) {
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
    // Without `data-list-number` the writer keeps a list like `1. 1. 1.` as it is written.
    const climbs = group.every(
      (item, at) => at === 0 || (item.orderedNumber ?? 0) > (group[at - 1]?.orderedNumber ?? -1)
    )
    const rendered = group
      .map((item) => {
        const children = item.children.length
          ? renderListItems(scope, item.children, renderBlocks)
          : ''
        const holdsBlocks = item.blockSource !== undefined || item.children.some(isBlocksAfterList)
        const blockAttrs =
          (holdsBlocks ? ` ${ITEM_BLOCKS_ATTRIBUTE}=""` : '') +
          (item.blankBefore ? ` ${BLANK_BEFORE_ATTRIBUTE}=""` : '')
        const number = item.orderedNumber
        const numberAttrs =
          number === null
            ? ''
            : ` value="${number}"${climbs ? ` data-list-number="${number}"` : ''}`
        if (kind === 'task') {
          const checked = item.task === true
          return (
            `<li data-checked="${String(checked)}"${numberAttrs}${blockAttrs}><label contenteditable="false">` +
            `<input type="checkbox" ${checked ? 'checked ' : ''}${scope.editable ? '' : 'disabled '}/>` +
            `</label><div>${itemContent(item, renderBlocks)}${children}</div></li>`
          )
        }
        return `<li${numberAttrs}${blockAttrs}>${itemContent(item, renderBlocks)}${children}</li>`
      })
      .join('')
    html.push(`<${tag}${attrs}${run}>${rendered}</${tag}>`)
  }
  return html.join('')
}
