import { unzoomedBoxPx } from '../terminal-text-unzoom'
import type {
  TerminalDocumentRowFactory,
  TerminalDocumentTerminal
} from '../document-terminal-shape'

const INDIC = /[\u0900-\u0dff]/
// A run of Indic letters, one punctuation mark, one space, or anything else.
// Combining marks, and whatever a joiner (\u200d) ties to it, share its cell and stay with it.
const TEXT_PARTS =
  /(?:[\u0900-\u0dff\u200c][\u0900-\u0dff\u200c\p{M}]*|\p{P}\p{M}*|[ \u00a0]|\u200d\S?|[^\u0900-\u0dff\u200c\u200d\p{P} \u00a0]+)(?:\u200d+\S[\u0900-\u0dff\u200c\p{M}]*)*\u200d*/gu
const PUNCTUATION_OR_SPACE = /^[\p{P} \u00a0]/u
const ENDS_WITH_SPACE = /[ \u00a0]$/

type IndicWord = { span: HTMLSpanElement; style: string; text: string }

function emptyCopy(span: HTMLSpanElement) {
  const copy = document.createElement('span')
  copy.className = span.className
  copy.style.cssText = span.style.cssText
  return copy
}

// Rejoin spans that differ only in letter spacing, so each word with its punctuation and one space is one span.
function joinIndicWords(spans: HTMLSpanElement[]) {
  const joined: HTMLSpanElement[] = []
  const words: IndicWord[] = []
  let word: IndicWord | null = null
  for (const span of spans) {
    const text = span.textContent ?? ''
    if (!word && !INDIC.test(text)) {
      joined.push(span)
      continue
    }
    const { letterSpacing } = span.style
    span.style.letterSpacing = ''
    const style = `${span.className}|${span.style.cssText}`
    let other: HTMLSpanElement | null = null
    for (const [part] of text.matchAll(TEXT_PARTS)) {
      const isIndic = INDIC.test(part)
      if (
        word &&
        word.style === style &&
        !ENDS_WITH_SPACE.test(word.text) &&
        (isIndic || PUNCTUATION_OR_SPACE.test(part))
      ) {
        word.text += part
      } else if (isIndic) {
        word = { span: emptyCopy(span), style, text: part }
        words.push(word)
        joined.push(word.span)
        other = null
      } else {
        word = null
        if (!other) {
          other = emptyCopy(span)
          other.style.letterSpacing = letterSpacing
          joined.push(other)
        }
        other.append(part)
      }
    }
  }
  return { joined, words }
}

// Give the word exactly its cells: narrow the text to them, or widen its space.
function fitWord({ span, text }: IndicWord, room: number, width: number) {
  span.style.letterSpacing = '0'
  span.style.width = unzoomedBoxPx(room)
  if (width <= room) {
    span.textContent = text
    span.style.wordSpacing = unzoomedBoxPx(room - width)
    return
  }
  // Scale an inner span, as scaling the background leaves seams between words.
  const narrowed = document.createElement('span')
  narrowed.textContent = text
  narrowed.style.cssText = `font-weight:inherit;text-decoration:inherit;zoom:1;transform-origin:0 0;transform:scaleX(${room / width})`
  span.append(narrowed)
}

// xterm's DOM renderer spaces each cell by itself, which cuts Indic vowel signs off their letters.
export function fitIndicWordsToCells(term: TerminalDocumentTerminal) {
  const unicode = term._core?.unicodeService
  const rowFactory = term._core?._renderService?._renderer?.value?._rowFactory
  if (!unicode?.getStringCellWidth || !rowFactory) {
    return
  }
  const createRow = rowFactory.createRow
  let measured = 0
  rowFactory.createRow = function (this: TerminalDocumentRowFactory, ...args) {
    const { joined, words } = joinIndicWords(createRow.apply(this, args))
    for (const word of words) {
      // xterm never trims these widths, and whole words can go on changing.
      if (++measured % 10_000 === 0) {
        args[9].clear()
      }
      const { classList } = word.span
      const width = args[9].get(
        word.text,
        classList.contains('xterm-bold'),
        classList.contains('xterm-italic')
      )
      fitWord(word, (unicode.getStringCellWidth?.(word.text) ?? 0) * args[8], width)
    }
    return joined
  }
}
