import { combineTransactionSteps, getChangedRanges } from '@tiptap/core'
import { inputRegexMatch as findClosedBacktickCode } from '@tiptap/extension-code'
import type { Mark, MarkType, Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import { AddMarkStep, ReplaceStep } from '@tiptap/pm/transform'
import { find as findLinks } from 'linkifyjs'
import { findProseUrlEnd, splitAtProseUrlTerminators } from '#shared/text/prose-url-boundary'
import { getChangedRangesOrBounds } from '../clipboard/rich-markdown-bulk-edit'

type BareLinkOptions = {
  type: MarkType
  defaultProtocol: string
  shouldAutoLink: (url: string) => boolean
}

type LinkRun = { from: number; to: number; text: string; mark: Mark }

/** The links a word stands for, with offsets into it. */
function linksInWord(
  word: string,
  { defaultProtocol, shouldAutoLink }: BareLinkOptions
): { from: number; to: number; href: string }[] {
  let offset = 0
  const links = splitAtProseUrlTerminators(word).flatMap((piece) => {
    const start = offset
    offset += piece.length
    return findLinks(piece, { defaultProtocol })
      .filter((link) => link.isLink && shouldAutoLink(link.value))
      .map(({ start: from, end, href }) => ({ from: start + from, to: start + end, href }))
  })
  if (links.length > 0 || findProseUrlEnd(word) !== -1) {
    return links
  }
  // Retyping a host passes through text such as `https://.com`; keep it linked, to itself.
  const whole = (href: string) => [{ from: 0, to: word.length, href }]
  if (/^[^\s@/]*@[^\s@/]*$/.test(word)) {
    return whole(`mailto:${word}`)
  }
  if (/^www\./i.test(word)) {
    return whole(`${defaultProtocol}://${word}`)
  }
  return /^https?:/i.test(word) ? whole(word) : []
}

/** Link runs clipped to the range, as an equal neighbouring link may share the text node. */
function linkRuns(doc: ProseMirrorNode, from: number, to: number, type: MarkType): LinkRun[] {
  const runs: LinkRun[] = []
  doc.nodesBetween(from, to, (node, pos) => {
    const mark = node.isText ? type.isInSet(node.marks) : undefined
    if (!mark) {
      return
    }
    const start = Math.max(pos, from)
    const text = (node.text ?? '').slice(start - pos, to - pos)
    const previous = runs.at(-1)
    // Bold or code inside a link splits its text nodes.
    if (previous?.to === start && previous.mark.eq(mark)) {
      previous.to += text.length
      previous.text += text
    } else {
      runs.push({ from: start, to: start + text.length, text, mark })
    }
  })
  return runs
}

/** Unlinked text continuing the word that ends at `pos`, stopping at any other link. */
function unlinkedWordTail(doc: ProseMirrorNode, pos: number, type: MarkType): string {
  const $pos = doc.resolve(pos)
  let tail = ''
  for (let index = $pos.index(); index < $pos.parent.childCount; index++) {
    const node = $pos.parent.child(index)
    if (!node.isText || type.isInSet(node.marks)) {
      break
    }
    const text = node.text ?? ''
    const word = /^\S*/.exec(text)![0]
    tail += word
    if (word.length < text.length) {
      break
    }
  }
  return tail
}

function textBefore(doc: ProseMirrorNode, pos: number): string {
  const { parent, parentOffset } = doc.resolve(pos)
  return parent.textBetween(Math.max(0, parentOffset - 2), parentOffset)
}

/** Whether text that ends at `to` with a backtick closes inline code opened before `from`. */
function closesCodeAround(doc: ProseMirrorNode, from: number, to: number): boolean {
  const { parent, parentOffset } = doc.resolve(to)
  const code = findClosedBacktickCode(parent.textBetween(0, parentOffset, undefined, '\ufffc'))
  return !!code && to - code.text.length < from
}

function isInsideCode(doc: ProseMirrorNode, pos: number): boolean {
  const { nodeBefore, nodeAfter } = doc.resolve(pos)
  // A line break or an image already splits the code.
  return [nodeBefore, nodeAfter].every(
    (node) => node?.isText && node.marks.some(({ type }) => type.spec.code)
  )
}

function keepsDestinations(transaction: Transaction): boolean {
  return Boolean(
    // Reloaded content and undo bring back their own destinations.
    transaction.getMeta('preventUpdate') ||
    transaction.getMeta('history$') ||
    transaction.getMeta('preventAutolink') ||
    // Changing marks under an active IME composition would interrupt it.
    transaction.getMeta('composition')
  )
}

function isBareLink(
  doc: ProseMirrorNode,
  { from, to, text, mark }: LinkRun,
  options: BareLinkOptions
): boolean {
  const isOwnAddress = (label: string): boolean => {
    const [link] = linksInWord(label, options)
    return link?.from === 0 && link.to === label.length && link.href === mark.attrs.href
  }
  return (
    !mark.attrs.title &&
    // Undoing the code shortcut puts its closing backtick back inside the link.
    (isOwnAddress(text) ||
      (text.endsWith('`') && closesCodeAround(doc, from, to) && isOwnAddress(text.slice(0, -1))))
  )
}

/** A bare URL is its own destination, so editing its text must move the link with it. */
export function createBareLinkSyncPlugin(options: BareLinkOptions): Plugin {
  const { type } = options
  return new Plugin({
    key: new PluginKey('richMarkdownBareLinkSync'),
    appendTransaction: (transactions, { doc: oldDoc }, { doc, storedMarks, tr }) => {
      if (
        !transactions.some(({ docChanged }) => docChanged) ||
        transactions.some(keepsDestinations)
      ) {
        return null
      }
      const inserted = transactions.some(
        (transaction) =>
          transaction.getMeta('paste') || ['paste', 'drop'].includes(transaction.getMeta('uiEvent'))
      )
      const storedLink = type.isInSet(storedMarks ?? [])
      let staleStoredLink = false
      const transform = combineTransactionSteps(oldDoc, [...transactions])
      for (const { oldRange, newRange } of getChangedRanges(transform)) {
        const $from = oldDoc.resolve(oldRange.from)
        const $to = oldDoc.resolve(oldRange.to)
        const searchFrom = $from.parent.isTextblock ? $from.start() : oldRange.from
        const searchTo = $to.parent.isTextblock ? $to.end() : oldRange.to
        // Text typed after `https://e.com/a.` can still extend the URL.
        const before = oldDoc.textBetween(searchFrom, oldRange.from, ' ', ' ')
        const wordFrom = oldRange.from - (before.split(/\s/).at(-1) ?? '').length
        for (const run of linkRuns(oldDoc, searchFrom, searchTo, type)) {
          if (run.to < wordFrom || run.from > oldRange.to || !isBareLink(oldDoc, run, options)) {
            continue
          }
          staleStoredLink ||= storedLink?.eq(run.mark) === true
          const replaced = oldRange.from <= run.from && oldRange.to >= run.to
          const $newFrom = doc.resolve(newRange.from)
          const withinText =
            $newFrom.parent.isTextblock && $newFrom.sameParent(doc.resolve(newRange.to))
          // Content that replaces a whole URL may bring a labelled link to the same address.
          if (replaced && (inserted || !withinText)) {
            continue
          }
          // In `<https://e.com/v1>/guide` the author ended the link early; keep the rest out.
          const oldWord = run.text + unlinkedWordTail(oldDoc, run.to, type)
          const endsEarly = linksInWord(oldWord, options)[0]?.to !== run.text.length
          const from = transform.mapping.map(run.from, -1)
          const to = transform.mapping.map(run.to, 1)
          for (const live of linkRuns(doc, from, to, type)) {
            const text = live.text + (endsEarly ? '' : unlinkedWordTail(doc, live.to, type))
            // Formatting a URL leaves its text, and so its destination, unchanged.
            if (!live.mark.eq(run.mark) || text === run.text) {
              continue
            }
            // Changing marks here would cancel the shortcut that turns `[label](url)` into a link or image.
            if (text === `${run.text})` && textBefore(doc, live.from).endsWith('](')) {
              continue
            }
            // Likewise, a typed backtick that closes inline code is not part of the URL before it.
            if (
              text.startsWith(run.text) &&
              newRange.to - newRange.from === 1 &&
              closesCodeAround(doc, live.from, newRange.to)
            ) {
              continue
            }
            tr.removeMark(live.from, live.to, type)
            for (const word of text.matchAll(/\S+/g)) {
              const start = live.from + word.index
              for (const link of linksInWord(word[0], options)) {
                tr.addMark(start + link.from, start + link.to, type.create({ href: link.href }))
              }
            }
          }
        }
      }
      // Deleting a whole link keeps its mark for the next typed text, which would point at the old URL.
      if (staleStoredLink) {
        return tr.setStoredMarks(type.removeFromSet(storedMarks ?? []))
      }
      return tr.docChanged && !tr.doc.eq(doc) ? tr : null
    }
  })
}

/** Markdown cannot link part of a code span, so a bare URL in new code becomes plain code. */
export function createCodeUrlPlugin(options: BareLinkOptions): Plugin {
  const { type } = options
  return new Plugin({
    key: new PluginKey('richMarkdownCodeUrl'),
    appendTransaction: (transactions, { doc: oldDoc }, { doc, storedMarks, tr }) => {
      const coded = transactions.filter(({ steps }) =>
        steps.some((step) => step instanceof AddMarkStep && step.mark.type.spec.code)
      )
      if (coded.length === 0 || transactions.some(keepsDestinations)) {
        return null
      }
      // The code command on a whole link keeps both. Typed or pasted backticks, deleted here, ask for plain code.
      const fromBackticks = coded.some(({ steps }) =>
        steps.some((step) => step instanceof ReplaceStep)
      )
      const transform = combineTransactionSteps(oldDoc, [...transactions])
      for (const { newRange } of getChangedRangesOrBounds(transform)) {
        // One more character on each side tells a URL inside a longer label from a bare one.
        const from = Math.max(0, newRange.from - 1)
        const to = Math.min(doc.content.size, newRange.to + 1)
        for (const run of linkRuns(doc, from, to, type)) {
          const splitsCode = isInsideCode(doc, run.from) || isInsideCode(doc, run.to)
          const isCode = doc.rangeHasMark(run.from, run.to, doc.type.schema.marks.code)
          if (isCode && (fromBackticks || splitsCode) && isBareLink(doc, run, options)) {
            tr.removeMark(run.from, run.to, type)
          }
        }
      }
      // Changing a mark drops the stored ones, and the next typed text would join the code.
      return tr.docChanged ? tr.setStoredMarks(storedMarks) : null
    }
  })
}
