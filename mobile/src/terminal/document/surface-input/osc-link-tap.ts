import { viewportToCell } from '../viewport/viewport-cell'
import type { ReplayScrollbackChange, TerminalDocumentScope } from '../document-scope'
import { setTerminalScrollback } from '../engine/terminal-host-settings'
import type {
  LegacyLink,
  TerminalDocumentBuffer,
  TerminalDocumentCell,
  TerminalDocumentLine,
  TerminalDocumentTerminal,
  TerminalOscLinkService
} from '../document-terminal-shape'
import type { TerminalOscLinkRange } from '../../../../../src/shared/terminal/links/terminal-osc-link-ranges'
import type { ParsedFileLinkLocation } from '../../../../../src/shared/file-links/file-link-location'
import { NAMED_RELATIVE_FOLDER_PATTERN } from '#shared/terminal/links/terminal-file-link-detection-ranges'
import { classifyTerminalOscLinkTarget } from '../../../../../src/shared/terminal/links/terminal-osc-link-target'

type TerminalOscLinkTarget =
  | { kind: 'url'; url: string }
  | { kind: 'file'; fileTap: ParsedFileLinkLocation }

// OSC 8 labels may hide the URL; probe guarded xterm internals and fall through when unavailable.
function oscLinkService(scope: TerminalDocumentScope): TerminalOscLinkService | null {
  try {
    const core = scope.term && scope.term._core
    if (!core) {
      return null
    }
    return (
      core._oscLinkService || (core._inputHandler && core._inputHandler._oscLinkService) || null
    )
  } catch {
    return null
  }
}

// A shifted suffix can land next to unrelated text that completes the old label.
function movedLinkIsIntact(line: TerminalDocumentLine, link: LegacyLink, start: number): boolean {
  for (let offset = 0; offset < link.width; offset++) {
    const attrs = line.getCell?.(start + offset)?.extended
    if (attrs?.urlId) {
      continue
    }
    let tag = attrs?.payload
    while (tag && tag.legacyLink !== link) {
      tag = tag.next
    }
    if (tag?.offset !== offset) {
      return false
    }
  }
  return true
}

// A wide glyph owns its second column and can leave a padding cell just before a wrap.
function wideGlyphAtBlank(
  term: TerminalDocumentTerminal,
  line: TerminalDocumentLine,
  { row, col }: { row: number; col: number },
  width: number | undefined
): TerminalDocumentCell | undefined {
  if (width === 0 && col > 0) {
    return line.getCell?.(col - 1)
  }
  // Alternate-screen lines can keep their old length after the grid narrows.
  const buffer = term.buffer.active
  if (width === 1 && col === term.cols - 1 && row + 1 < buffer.length) {
    const next = buffer.getLine(row + 1)
    return next?.isWrapped ? next.getCell?.(0) : undefined
  }
  return undefined
}

export function oscLinkAtViewportPoint(
  scope: TerminalDocumentScope,
  clientX: number,
  clientY: number
) {
  try {
    const cell = viewportToCell(scope, clientX, clientY)
    if (!cell) {
      return null
    }
    const term = scope.term!
    const line = term.buffer.active.getLine(cell.row)
    if (!line) {
      return null
    }
    const hit = line.getCell?.(cell.col)
    const attrs = hit?.extended
    if (attrs?.urlId) {
      // An insert can detach a wide glyph's second column without clearing its link.
      if (hit?.getChars?.() === '') {
        const lead = wideGlyphAtBlank(term, line, cell, hit.getWidth?.())
        if (lead?.getWidth?.() !== 2 || lead.extended?.urlId !== attrs.urlId) {
          return null
        }
      }
      const uri = attrs.urlData?.uri ?? oscLinkService(scope)?.getLinkData?.(attrs.urlId)?.uri
      return terminalOscLinkTarget(uri)
    }
    for (let tag = attrs?.payload; tag?.legacyLink; tag = tag.next) {
      const link = tag.legacyLink
      if (tag.offset === -1) {
        const lead = wideGlyphAtBlank(term, line, cell, hit?.getWidth?.())
        const leadTag = lead?.extended?.payload
        if (lead?.getWidth?.() === 2 && leadTag?.legacyLink === link && leadTag.offset === 0) {
          return terminalOscLinkTarget(link.uri)
        }
        continue
      }
      const start = cell.col - tag.offset
      const end = start + link.width
      if (
        start >= 0 &&
        end <= line.length &&
        line.translateToString(false, start, end) === link.label &&
        (start === link.startCol || movedLinkIsIntact(line, link, start))
      ) {
        return terminalOscLinkTarget(link.uri)
      }
    }
  } catch {}
  return null
}

function terminalOscLinkTarget(uri: unknown): TerminalOscLinkTarget | null {
  if (typeof uri !== 'string') {
    return null
  }
  // The phone can't tell the host's platform; the host's resolver decides Windows and UNC paths.
  const target = classifyTerminalOscLinkTarget(uri, { windowsPathsFirst: true, allowUncHost: true })
  if (target?.kind === 'url') {
    return target
  }
  const fileTap =
    target?.kind === 'file-url'
      ? { pathText: target.target.filePath, line: target.target.line, column: target.target.column }
      : target?.kind === 'path' && !NAMED_RELATIVE_FOLDER_PATTERN.test(target.link.pathText)
        ? { pathText: target.link.pathText, line: target.link.line, column: target.link.column }
        : null
  return fileTap ? { kind: 'file', fileTap } : null
}

// On an unopened probe only, stamp each printed code point with its ordinal in the RGB field.
function traceReplay(
  probe: TerminalDocumentTerminal,
  replay: string,
  limits: ReplayScrollbackChange[] = []
): number {
  const { unicode } = probe
  const base = probe._core?.unicodeService?._providers?.[unicode.activeVersion]
  const input = probe._core?._inputHandler
  const getPen = input?.getAttrData?.bind(input)
  if (!base || !getPen || !probe.parser) {
    return 0
  }
  // REP and DECALN synthesize cells without a stable print ordinal across different grids.
  let synthetic = false
  const markSynthetic = () => {
    synthetic = true
    return false
  }
  probe.parser.registerCsiHandler({ final: 'b' }, markSynthetic)
  probe.parser.registerEscHandler({ intermediates: '#', final: '8' }, markSynthetic)
  let ordinal = 0
  unicode.register({
    version: 'orca-replay-trace',
    wcwidth: (code) => base.wcwidth(code),
    charProperties(code, preceding) {
      const pen = getPen()
      pen.fg = (pen.fg & ~0x03ffffff) | 0x03000000 | ++ordinal
      return base.charProperties(code, preceding)
    }
  })
  unicode.activeVersion = 'orca-replay-trace'
  let start = 0
  function parseTo(end: number) {
    if (!Number.isInteger(end) || end < start || end > replay.length) {
      return false
    }
    if (end === start) {
      return true
    }
    let parsed = false
    probe.write(replay.slice(start, end), () => {
      parsed = true
    })
    probe._core?._writeBuffer?.flushSyncAttempt?.()
    start = end
    return parsed
  }
  for (const { offset, rows } of limits) {
    if (!parseTo(offset)) {
      return 0
    }
    setTerminalScrollback(probe, rows)
  }
  return parseTo(replay.length) && !synthetic && ordinal <= 0xffffff ? ordinal : 0
}

function printNumber(cell: TerminalDocumentCell | undefined): number {
  return cell?.isFgRGB?.() && cell.getChars?.() ? (cell.getFgColor?.() ?? 0) : 0
}

function indexPrintPositions(
  buffer: TerminalDocumentBuffer,
  cols: number,
  count: number,
  scratch: TerminalDocumentCell | undefined
): Int32Array {
  // One-based positions, with zero for missing and -1 for ambiguous prints.
  const positions = new Int32Array(count + 1)
  for (let row = 0; row < buffer.length; row++) {
    const line = buffer.getLine(row)
    if (!line?.getCell) {
      continue
    }
    for (let col = 0; col < cols; col++) {
      const id = printNumber(line.getCell(col, scratch))
      if (id && id <= count) {
        positions[id] = positions[id] ? -1 : row * cols + col + 1
      }
    }
  }
  return positions
}

function matchesProjectedCell(
  source: TerminalDocumentCell | undefined,
  target: TerminalDocumentCell | undefined,
  live: TerminalDocumentCell | undefined
): boolean {
  if (!source || !target || !live || (source.extended?.urlId && !live.extended?.urlId)) {
    return false
  }
  const chars = source.getChars?.()
  const width = source.getWidth?.()
  return (
    chars === target.getChars?.() &&
    chars === live.getChars?.() &&
    width === target.getWidth?.() &&
    width === live.getWidth?.()
  )
}

function hasWrapPadding(
  buffer: TerminalDocumentBuffer,
  row: number,
  cols: number,
  ordinal?: number
) {
  // xterm fills the last column with the wide glyph's attributes. Erasing it clears the stamp.
  const pad = buffer.getLine(row - 1)?.getCell?.(cols - 1)
  return (
    pad?.getWidth?.() === 1 &&
    pad.getChars?.() === '' &&
    (ordinal === undefined || (pad.isFgRGB?.() && pad.getFgColor?.() === ordinal))
  )
}

// A resized replay can move an "Open" onto a different "Open". Follow the original print.
export function matchingLegacyLinks(
  source: TerminalDocumentTerminal,
  target: TerminalDocumentTerminal,
  term: TerminalDocumentTerminal,
  replay: string,
  links: TerminalOscLinkRange[],
  limits: ReplayScrollbackChange[] = []
): TerminalOscLinkRange[] {
  if (
    source.unicode.activeVersion !== term.unicode.activeVersion ||
    target.unicode.activeVersion !== term.unicode.activeVersion
  ) {
    return []
  }
  const count = traceReplay(source, replay)
  if (!count || count !== traceReplay(target, replay, limits)) {
    return []
  }
  const before = source.buffer.active
  const after = target.buffer.active
  const live = term.buffer.active
  if (before.type !== live.type || after.type !== live.type || after.length !== live.length) {
    return []
  }

  const resizedCell = after.getNullCell?.()
  const positions = indexPrintPositions(after, term.cols, count, resizedCell)
  const originalCell = before.getNullCell?.()
  const liveCell = live.getNullCell?.()
  const matches: TerminalOscLinkRange[] = []

  function appendFragments(from: TerminalDocumentLine, link: TerminalOscLinkRange) {
    let fragment: TerminalOscLinkRange | undefined
    for (let x = link.startCol; x < link.endCol; x++) {
      const a = from.getCell?.(x, originalCell)
      const id = printNumber(a)
      const index = (positions[id] ?? 0) - 1
      if (index < 0) {
        continue
      }
      const row = Math.floor(index / term.cols)
      const col = index % term.cols
      const to = after.getLine(row)
      const line = live.getLine(row)
      if (
        !to?.getCell ||
        !line?.getCell ||
        !matchesProjectedCell(a, to.getCell(col, resizedCell), line.getCell(col, liveCell))
      ) {
        continue
      }
      const wide = a?.getWidth?.() === 2
      let endCol = col + 1
      if (
        wide &&
        x + 1 < link.endCol &&
        from.getCell?.(x + 1, originalCell)?.getWidth?.() === 0 &&
        to.getCell(endCol, resizedCell)?.getWidth?.() === 0 &&
        line.getCell(endCol, liveCell)?.getWidth?.() === 0
      ) {
        endCol++
        x++
      }
      // A rewrap or overwrite can split one source label into several surviving runs.
      if (fragment?.row === row && fragment.endCol === col) {
        fragment.endCol = endCol
        continue
      }
      if (
        wide &&
        col === 0 &&
        row > 0 &&
        to.isWrapped &&
        line.isWrapped &&
        hasWrapPadding(after, row, term.cols, id) &&
        hasWrapPadding(live, row, term.cols)
      ) {
        matches.push({ row: row - 1, startCol: term.cols - 1, endCol: term.cols, uri: link.uri })
      }
      fragment = { row, startCol: col, endCol, uri: link.uri }
      matches.push(fragment)
    }
  }
  for (const link of links) {
    if (link.row < 0 || link.row >= before.length || link.startCol >= link.endCol) {
      continue
    }
    const from = before.getLine(link.row)
    if (from && link.startCol >= 0 && link.endCol <= source.cols) {
      appendFragments(from, link)
    }
  }
  return matches
}

function wrappedLink(buffer: TerminalDocumentBuffer, row: number) {
  if (row + 1 < buffer.length) {
    const next = buffer.getLine(row + 1)
    const lead = next?.isWrapped && next.getCell?.(0)
    if (lead && lead.getWidth?.() === 2) {
      return lead.extended?.payload?.legacyLink
    }
  }
  return undefined
}

// Older hosts can send separate ranges without OSC 8. Keep them on the original cells through reflow and recycling.
export function attachLegacyOscLinks(
  term: TerminalDocumentTerminal,
  links: TerminalOscLinkRange[],
  validate?: () => TerminalOscLinkRange[]
) {
  const buffer = term.buffer.active
  const scratch = buffer.getNullCell?.()
  if (
    validate &&
    links.some(({ row, startCol, endCol, uri }) => {
      if (row < 0 || startCol < 0 || endCol <= startCol) {
        return false
      }
      if (row >= buffer.length || endCol > term.cols) {
        return true
      }
      const line = buffer.getLine(row)
      for (let col = startCol; col < endCol; col++) {
        if (line?.getCell?.(col, scratch)?.extended?.urlData?.uri !== uri) {
          return true
        }
      }
      return false
    })
  ) {
    links = validate()
  }
  // Prepend in reverse to preserve the host's priority for overlapping ranges.
  for (let i = links.length - 1; i >= 0; i--) {
    const { row, startCol, endCol, uri } = links[i]!
    if (row < 0 || row >= buffer.length || startCol < 0) {
      continue
    }
    const line = buffer.getLine(row)
    if (!line?.getCell || !line.setCell) {
      continue
    }
    const end = Math.min(line.length, endCol)
    const last = end === term.cols ? line.getCell(end - 1, scratch) : undefined
    const textEnd = last?.getWidth?.() === 1 && last.getChars?.() === '' ? end - 1 : end
    let legacyLink: LegacyLink | undefined
    for (let col = startCol; col < end; col++) {
      const cell = line.getCell(col, scratch)
      const attrs = cell?.extended
      if (
        !cell?.updateExtended ||
        !attrs?.clone ||
        attrs.urlId ||
        (attrs.payload && !attrs.payload.legacyLink)
      ) {
        continue
      }
      let offset = col - startCol
      if (col === textEnd) {
        // Keep padding separate: it disappears on widening and loses its link with its glyph.
        const lead = wrappedLink(buffer, row)
        if (!lead || lead.uri !== uri) {
          continue
        }
        legacyLink = lead
        offset = -1
      } else {
        legacyLink ??= {
          uri,
          startCol,
          label: line.translateToString(false, startCol, textEnd),
          width: textEnd - startCol
        }
      }
      if (!legacyLink.label) {
        break
      }
      // A surviving suffix can match another label after an edit. Keep its original offset.
      cell.extended = attrs.clone()
      cell.extended.payload = { legacyLink, offset, next: attrs.payload }
      cell.updateExtended()
      line.setCell(col, cell)
    }
  }
}
