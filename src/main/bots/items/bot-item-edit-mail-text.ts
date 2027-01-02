// What item mail says of an edit: each changed field's text before and after, fenced. A long text shows
// only its changed lines, and Orca says outside the fence what it left out.
import { structuredPatch } from 'diff'
import { botItemEventId } from '#shared/bots/items/bot-items'
import { fenceQuotedText } from '#shared/quoted-text-fence'
import {
  sliceAtCodeUnitLimit,
  sliceTailAtCodeUnitLimit
} from '#shared/text/surrogate-safe-text-slice'
import type { BotItemEventRecord } from './bot-items-schema'

const FIELD_WORDS = { title: 'title', description: 'description', doneMeans: 'done means' } as const
const FIELDS = ['title', 'description', 'doneMeans'] as const

/** Texts up to this long are shown whole. */
const WHOLE_MAX = 600
const CONTEXT_LINES = 2
/** Kept on each side of a change inside a long line. */
const CONTEXT_CHARS = 120
/** The diff runs on the main process; past this many edits the texts are compared by their shared ends. */
const MAX_LINE_EDITS = 256
/** How much of one field's before, and of its after, a mail quotes. */
const SIDE_MAX = 2_000
const SIDE_MIN = 100
/** Past this a mail quotes less of its edits; the owner's comments are never cut. */
const MAIL_MAX = 16_000

type FieldEdit = { field: (typeof FIELDS)[number]; from: string; to: string }
type Sides = { from: string; to: string }

function fieldEdits(event: BotItemEventRecord): FieldEdit[] {
  const fields = event.data.fields
  if (typeof fields !== 'object' || fields === null) {
    return []
  }
  const changed = new Map<string, unknown>(Object.entries(fields))
  return FIELDS.flatMap((field) => {
    const change = changed.get(field)
    if (typeof change !== 'object' || change === null || !('from' in change && 'to' in change)) {
      return []
    }
    const { from, to } = change
    return [
      { field, from: typeof from === 'string' ? from : '', to: typeof to === 'string' ? to : '' }
    ]
  })
}

/** "edited its title and description"; "edited it" when the event names no field this build knows. */
export function botItemEditWords(event: BotItemEventRecord): string {
  const names = fieldEdits(event).map(({ field }) => FIELD_WORDS[field])
  const last = names.pop()
  return last
    ? `edited its ${names.length > 0 ? `${names.join(', ')} and ` : ''}${last}`
    : 'edited it'
}

/** Every changed field of an edit, quoting at most `sideMax` of its text before and after. */
export function botItemEditQuotes(
  event: BotItemEventRecord,
  itemNumber: number,
  sideMax: number
): string {
  const cut: string[] = []
  const quotes = fieldEdits(event).map(({ field, from, to }) => {
    const name = FIELD_WORDS[field]
    const shown = shownChange({ from, to }, sideMax)
    if (shown.cut) {
      cut.push(name)
    }
    const part = shown.whole ? '' : ' (changed parts only, "…" where text is left out)'
    return `\nIts ${name} before${part}${quote(shown.from)}\nIts ${name} after${part}${quote(shown.to)}`
  })
  if (quotes.length === 0) {
    return ''
  }
  const note =
    cut.length > 0
      ? `\n  [Orca: truncated: the change to its ${cut.join(' and ')} is too long for this mail, so part of it is missing above. Read the text as it is now with \`orca bot item show ${itemNumber}\`; the text before is in \`orca bot item show ${itemNumber} --after ${botItemEventId(event.id - 1)} --json\`.]`
      : ''
  return `:${quotes.join('')}${note}`
}

/** `render` with as much of each edit quoted as keeps the mail within its limit. */
export function withinBotItemMailLimit(render: (sideMax: number) => string): string {
  let sideMax = SIDE_MAX
  let text = render(sideMax)
  while (text.length > MAIL_MAX && sideMax > SIDE_MIN) {
    sideMax = Math.max(SIDE_MIN, Math.floor(sideMax / 2))
    text = render(sideMax)
  }
  return text
}

const quote = (text: string): string => (text ? `:\n${fenceQuotedText(text)}` : ': empty')

function shownChange(change: Sides, sideMax: number): Sides & { whole: boolean; cut: boolean } {
  if (Math.max(change.from.length, change.to.length) <= Math.min(WHOLE_MAX, sideMax)) {
    return { ...change, whole: true, cut: false }
  }
  const shown: Sides = { from: '', to: '' }
  for (const [index, part] of changedParts(change).entries()) {
    const from = index > 0 ? `${shown.from}\n${part.from}` : part.from
    const to = index > 0 ? `${shown.to}\n${part.to}` : part.to
    const cut = Math.max(from.length, to.length) > sideMax
    // A part that doesn't fit is dropped whole, except the first: a mail always quotes some change.
    if (cut && index > 0) {
      return { ...shown, whole: false, cut }
    }
    shown.from = clipped(from, sideMax)
    shown.to = clipped(to, sideMax)
    if (cut) {
      return { ...shown, whole: false, cut }
    }
  }
  return { ...shown, whole: shown.from === change.from && shown.to === change.to, cut: false }
}

const clipped = (text: string, max: number): string =>
  text.length > max ? `${sliceAtCodeUnitLimit(text, max)}…` : text

/** The places two texts differ, each with the lines around it. */
function changedParts({ from, to }: Sides): Sides[] {
  if (!from || !to) {
    return [{ from, to }]
  }
  const patch = structuredPatch('', '', `${from}\n`, `${to}\n`, undefined, undefined, {
    context: CONTEXT_LINES,
    maxEditLength: MAX_LINE_EDITS
  })
  if (!patch) {
    return [betweenSharedEnds({ from, to })]
  }
  const lineCount = from.split('\n').length
  return patch.hunks.map((hunk, index) => {
    const side = (gone: string): string =>
      hunk.lines.flatMap((line) => (line.startsWith(gone) ? [] : [line.slice(1)])).join('\n')
    const part = betweenSharedEnds({ from: side('+'), to: side('-') })
    const before = hunk.oldStart > 1 ? '…\n' : ''
    const last = index === patch.hunks.length - 1
    const after = last && hunk.oldStart + hunk.oldLines <= lineCount ? '\n…' : ''
    return { from: `${before}${part.from}${after}`, to: `${before}${part.to}${after}` }
  })
}

/** Long texts without most of what both start and end with. */
function betweenSharedEnds({ from, to }: Sides): Sides {
  if (Math.max(from.length, to.length) <= WHOLE_MAX) {
    return { from, to }
  }
  const shortest = Math.min(from.length, to.length)
  let head = 0
  while (head < shortest && from[head] === to[head]) {
    head += 1
  }
  let tail = 0
  while (tail < shortest - head && from.at(-1 - tail) === to.at(-1 - tail)) {
    tail += 1
  }
  const start = head > CONTEXT_CHARS ? head - CONTEXT_CHARS : 0
  const end = tail > CONTEXT_CHARS ? tail - CONTEXT_CHARS : 0
  const middle = (text: string): string => {
    const upToEnd = sliceAtCodeUnitLimit(text, text.length - end)
    const kept = sliceTailAtCodeUnitLimit(upToEnd, upToEnd.length - start)
    return `${start > 0 ? '…' : ''}${kept}${end > 0 ? '…' : ''}`
  }
  return { from: middle(from), to: middle(to) }
}
