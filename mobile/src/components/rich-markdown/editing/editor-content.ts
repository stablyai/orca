import { blockMarkdown } from '../serialization/html-block-markdown'
import { bareUrlLink, isBareUrl } from '../serialization/html-emphasis-delimiter'
import { listItemNumbers } from '../serialization/html-list-markdown'
import { escapeLiteralHtml } from '../serialization/markdown-escaping'
import { markdownToHtml } from '../serialization/markdown-to-html'
import {
  BARE_URL_LINK_ATTRIBUTE,
  LIST_RUN_ATTRIBUTE,
  WORKSPACE_IMAGE_PATH_ATTRIBUTE
} from '../serialization/markdown-inline-render'
import { post } from '../document/host-bridge'
import { editorElement } from './editor-surface'
import type { RichMarkdownEditorScope } from '../document/document-scope'
import {
  detectDominantEol,
  restoreEol,
  toLf
} from '../../../../../src/shared/editor/saving/editor-line-endings'
import {
  extractFrontMatter,
  frontMatterLineEnding,
  prependFrontMatter
} from '../../../../../src/shared/markdown/markdown-front-matter'
import {
  splitByteOrderMark,
  withByteOrderMarkOf
} from '../../../../../src/shared/text/byte-order-mark'

export const TASK_CHECKBOX_HTML = '<label contenteditable="false"><input type="checkbox" /></label>'
const LEADING_BLANK_LINES = /^(?:[ \t]*\r?\n)*/
const FRONT_MATTER_ATTRIBUTE = 'data-front-matter'

// A run joins tight only to the run beside it split from its own source list; a blank line loosens it.
function blockGap(node: Node, previous: Node): string {
  if (!(node instanceof Element)) {
    return '\n\n'
  }
  const run = node.getAttribute(LIST_RUN_ATTRIBUTE)
  const sibling = node.previousElementSibling
  return run && sibling === previous && sibling.getAttribute(LIST_RUN_ATTRIBUTE) === run
    ? '\n'
    : '\n\n'
}

/** What the surface holds right now, as markdown: every body block, blank ones dropped. */
export function currentMarkdown(scope: RichMarkdownEditorScope): string {
  let markdown = ''
  let previous: Node | undefined
  for (const node of editorElement(scope).childNodes) {
    if (node instanceof Element && node.hasAttribute(FRONT_MATTER_ATTRIBUTE)) {
      continue
    }
    const block = blockMarkdown(node)
    if (!block.trim()) {
      continue
    }
    markdown += previous ? blockGap(node, previous) + block : block
    previous = node
  }
  return markdown.trimEnd()
}

// A task's own words: its checkbox label, nested lists and code blocks are not part of its name.
function ownTaskText(node: Node): string {
  if (node.nodeType === node.TEXT_NODE) {
    return node.nodeValue ?? ''
  }
  if (!(node instanceof Element) || node.matches('label, ul, ol, pre')) {
    return ''
  }
  if (node.matches('br')) {
    return ' '
  }
  const text = Array.from(node.childNodes, ownTaskText).join('')
  return node.matches('p, div') ? ` ${text} ` : text
}

/** Keep a control on every task, named from its live text and disabled in a read-only document. */
export function syncTaskCheckboxes(scope: RichMarkdownEditorScope) {
  editorElement(scope)
    .querySelectorAll('ul[data-type="taskList"] > li')
    .forEach((item) => {
      // Enter copies an item's tick but not its checkbox.
      if (!item.querySelector(':scope > label')) {
        item.setAttribute('data-checked', 'false')
        item.insertAdjacentHTML('afterbegin', TASK_CHECKBOX_HTML)
      }
    })
  editorElement(scope)
    .querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
    .forEach((input) => {
      input.disabled = !scope.editable
      const item = input.closest('li')
      const label = (item ? ownTaskText(item).replace(/\s+/g, ' ').trim() : '') || 'Task'
      if (input.getAttribute('aria-label') !== label) {
        input.setAttribute('aria-label', label)
      }
    })
}

/** Show the number each item saves with; its source number stays, so undo can return to it. */
function syncListNumbers(scope: RichMarkdownEditorScope) {
  editorElement(scope)
    .querySelectorAll('ol')
    .forEach((list) => {
      listItemNumbers(list).forEach((number, index) => {
        const item = list.children.item(index)
        if (item?.hasAttribute('data-list-number')) {
          item.setAttribute('value', String(number))
        }
      })
    })
}

/** Keep bare-URL anchors' href in sync with their edited text so live clicks match saved markdown. */
function syncBareUrlLinks(scope: RichMarkdownEditorScope) {
  editorElement(scope)
    .querySelectorAll<HTMLAnchorElement>(`a[${BARE_URL_LINK_ATTRIBUTE}]`)
    .forEach((link) => {
      if (!isBareUrl(link)) {
        return
      }
      const url = bareUrlLink(link)
      if (link.getAttribute('href') !== url) {
        link.setAttribute('href', url)
        link.setAttribute(BARE_URL_LINK_ATTRIBUTE, url)
      }
    })
}

// Echo host generation unchanged for stale-change filtering; suppressInput excludes document’s own rewrites.
export function emitChange(scope: RichMarkdownEditorScope) {
  if (scope.suppressInput || !scope.editable) {
    return
  }
  scope.clearTimer(scope.inputTimer)
  syncBareUrlLinks(scope)
  syncTaskCheckboxes(scope)
  syncListNumbers(scope)
  showWorkspaceImages(scope)
  const pendingGeneration = scope.documentGeneration
  const body = currentMarkdown(scope)
  const text = body ? `${body}${scope.trailingNewline ? '\n' : ''}` : ''
  const markdown = prependFrontMatter(
    scope.frontMatter,
    scope.crlf ? restoreEol(toLf(text), '\r\n') : text
  )
  scope.lastMarkdown = withByteOrderMarkOf(scope.bom, markdown)
  post(scope, { type: 'change', markdown: scope.lastMarkdown, generation: pendingGeneration })
}

export function setMarkdown(scope: RichMarkdownEditorScope, markdown: string, generation: number) {
  scope.clearTimer(scope.inputTimer)
  scope.documentGeneration = Number(generation) || 0
  scope.suppressInput = true
  // Why: replacing innerHTML detaches the remembered caret's nodes.
  scope.savedSelectionRange = null
  scope.selectionDroppedOnBlur = false
  scope.lastMarkdown = String(markdown || '')
  const { bom, text } = splitByteOrderMark(scope.lastMarkdown)
  scope.bom = bom
  scope.trailingNewline = scope.lastMarkdown.endsWith('\n')
  // Why: the surface drops blank blocks, so the blank lines after the front matter stay with it.
  const body = extractFrontMatter(text)?.body.replace(LEADING_BLANK_LINES, '') ?? text
  scope.frontMatter = text.slice(0, text.length - body.length)
  // Why: the surface reads LF only; like the desktop rich editor, the body alone picks the ending it saves.
  scope.crlf = body.includes('\n')
    ? detectDominantEol(body) === '\r\n'
    : frontMatterLineEnding(scope.frontMatter) === '\r\n'
  scope.workspaceImageSources.clear()
  editorElement(scope).innerHTML = frontMatterHtml(scope.frontMatter) + markdownToHtml(scope, body)
  syncTaskCheckboxes(scope)
  scope.suppressInput = false
  showWorkspaceImages(scope)
}

// Why: front matter is shown read-only; emitChange writes scope.frontMatter back, never this block.
function frontMatterHtml(frontMatter: string): string {
  if (!frontMatter) {
    return ''
  }
  const text = escapeLiteralHtml(frontMatter.trimEnd())
  return `<pre ${FRONT_MATTER_ATTRIBUTE} contenteditable="false"><code>${text}</code></pre>`
}

// Edits reuse each render's loads (undo and paste bring back images with no source); a failed path waits for the next render.
function showWorkspaceImages(scope: RichMarkdownEditorScope) {
  editorElement(scope)
    .querySelectorAll<HTMLImageElement>(`img[${WORKSPACE_IMAGE_PATH_ATTRIBUTE}]:not([src])`)
    .forEach((image) => {
      const path = image.getAttribute(WORKSPACE_IMAGE_PATH_ATTRIBUTE) ?? ''
      let source = scope.workspaceImageSources.get(path)
      if (!source) {
        source = scope.loadImageSource(path)
        scope.workspaceImageSources.set(path, source)
      }
      source.then(
        (src) => {
          if (!scope.stopped && !image.hasAttribute('src')) {
            image.src = src
          }
        },
        () => {}
      )
    })
}

// Cancel pending callback to release scope and prevent change after unmount/content replacement; currently nothing schedules timer, but cancellation must accompany future use.
export function stopEditorContent(scope: RichMarkdownEditorScope) {
  scope.clearTimer(scope.inputTimer)
  scope.inputTimer = null
}

export function setEditable(scope: RichMarkdownEditorScope, editable: boolean) {
  scope.editable = Boolean(editable)
  editorElement(scope).setAttribute('contenteditable', scope.editable ? 'true' : 'false')
  syncTaskCheckboxes(scope)
}
