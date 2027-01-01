import type { ResolvedPos } from '@tiptap/pm/model'
import { takesOnlyPastedText } from './rich-markdown-paste-target'

// What syntax highlighters put around each line of code. Some leave no line break between two of them.
// Prism's "token line" is only the text after the sign in a diff.
const CODE_LINE = 'div:not(.gutter), .line:not(.token), [data-line]'
// Kept as the editor reads them, since plain text would lose or join them.
const NOT_PLAIN_TEXT = 'img, hr, table, li, p, h1, h2, h3, h4, h5, h6'

/** Gives code copied from a web page its lines back, which the page keeps apart only with elements and CSS. */
export function restorePastedCodeLines(root: Element, context?: ResolvedPos): void {
  const takesBlock = !context || takesCodeBlock(context)
  restoreLooseLines(root, takesBlock)
  for (const pre of root.querySelectorAll('pre')) {
    const code = readCodeElement(pre)
    // Code pasted into a table cell, or first into a line of text, joins that text, and there a <div> is a better break.
    const joinsText =
      !takesBlock &&
      (root.firstElementChild?.contains(pre) || (context && takesOnlyPastedText(context)))
    if (
      code?.querySelector(CODE_LINE) &&
      !code.querySelector(joinsText ? `${NOT_PLAIN_TEXT}, div` : NOT_PLAIN_TEXT)
    ) {
      const text = readCodeLines(code)
      if (code === pre) {
        // The first one names the language.
        const first =
          pre.querySelector('code')?.cloneNode() ?? pre.ownerDocument.createElement('code')
        first.textContent = text
        pre.replaceChildren(first)
      } else {
        code.textContent = text
        moveOutOfCode(pre, code)
      }
    }
  }
}

/** The code of a block, or the whole block if it has several, such as one for each line. */
function readCodeElement(pre: Element): Element | null {
  const code = pre.querySelector('code')
  const others = Array.from(pre.querySelectorAll('code')).some((other) => !code?.contains(other))
  return others ? pre : code
}

/** A title, link or button that the page puts beside the code would become part of its first or last line. */
function moveOutOfCode(pre: Element, code: Element): void {
  const before = pre.ownerDocument.createElement('div')
  const after = pre.ownerDocument.createElement('div')
  for (let node = code; node !== pre && node.parentElement; node = node.parentElement) {
    while (node.previousSibling) {
      before.prepend(node.previousSibling)
    }
    while (node.nextSibling) {
      after.append(node.nextSibling)
    }
  }
  if (hasContent(before)) {
    pre.before(before)
  }
  if (hasContent(after)) {
    pre.after(after)
  }
}

function hasContent(element: Element): boolean {
  return Boolean(element.textContent?.trim()) || element.querySelector('img, hr') !== null
}

function takesCodeBlock($pos: ResolvedPos): boolean {
  const { codeBlock } = $pos.doc.type.schema.nodes
  return (
    $pos.depth > 0 &&
    $pos.parent.content.size === 0 &&
    !takesOnlyPastedText($pos) &&
    $pos.node(-1).canReplaceWith($pos.index(-1), $pos.indexAfter(-1), codeBlock)
  )
}

/** Browsers leave the <pre> out of a copy made inside it if its lines are elements, and put its style on each. */
function restoreLooseLines(root: Element, takesBlock: boolean): void {
  // Windows puts comments around the copied markup.
  const nodes = Array.from(root.childNodes).filter((node) => !(node instanceof Comment))
  const lines: HTMLElement[] = []
  for (const node of nodes) {
    if (node instanceof HTMLElement && node.matches(CODE_LINE)) {
      const { whiteSpace, fontFamily } = node.style
      const isCode = whiteSpace === 'pre' && /mono/i.test(fontFamily)
      if (!isCode || node.querySelector(`${NOT_PLAIN_TEXT}, div`)) {
        return
      }
      lines.push(node)
    } else if (
      node.textContent?.trim() ||
      (node instanceof Element && (node.matches('img, hr') || hasContent(node)))
    ) {
      return
    }
  }
  if (lines.length < 2) {
    return
  }
  if (takesBlock) {
    const code = root.ownerDocument.createElement('code')
    for (const node of nodes.slice(nodes.indexOf(lines[0]), nodes.indexOf(lines.at(-1)!) + 1)) {
      code.append(node)
    }
    const pre = root.ownerDocument.createElement('pre')
    pre.append(code)
    root.replaceChildren(pre)
    return
  }
  for (const line of lines.slice(1)) {
    const before = line.previousSibling
    const isBroken =
      before?.nodeName === 'BR' ||
      before?.lastChild?.nodeName === 'BR' ||
      before?.textContent?.endsWith('\n')
    if (line.localName !== 'div' && !isBroken) {
      line.before(root.ownerDocument.createElement('br'))
    }
  }
}

function readCodeLines(code: Element): string {
  let text = ''
  // Set after a line that did not end in a line break: whatever follows needs one.
  let owesBreak = false
  const read = (node: Node): void => {
    if (node.nodeName === 'STYLE' || node.nodeName === 'SCRIPT') {
      return
    }
    if (node instanceof Text || node.nodeName === 'BR') {
      const part = node instanceof Text ? node.data : '\n'
      if (part) {
        text += owesBreak && !/^[ \t]*\n/.test(part) ? `\n${part}` : part
        owesBreak = false
      }
      return
    }
    const isLine =
      node instanceof Element && node.matches(CODE_LINE) && !node.querySelector(CODE_LINE)
    const bringsBreak =
      isLine && node.localName !== 'div' && /^\n[^\n]/.test(node.textContent ?? '')
    if (isLine && !bringsBreak && (owesBreak || text.slice(text.lastIndexOf('\n') + 1).trim())) {
      text += '\n'
      owesBreak = false
    }
    const start = text.length
    node.childNodes.forEach(read)
    if (isLine) {
      owesBreak = text.length === start || !text.endsWith('\n')
    }
  }
  code.childNodes.forEach(read)
  return text.replace(/\n$/, '')
}
