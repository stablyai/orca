import { common, createLowlight } from 'lowlight'
import { detectMobileFileLanguage } from './mobile-file-language'
import { tokenKindForClasses } from './mobile-file-syntax-tokens'
import { trimSyntaxSegmentsToLineBoundary } from './mobile-code-line-display'

export type MobileSyntaxTokenKind =
  | 'plain'
  | 'comment'
  | 'keyword'
  | 'string'
  | 'number'
  | 'type'
  | 'function'
  | 'variable'
  | 'meta'
  | 'tag'

export type MobileSyntaxSegment = {
  text: string
  kind: MobileSyntaxTokenKind
}

export type MobileHighlightedDiffLine<TLine> = TLine & {
  segments: MobileSyntaxSegment[]
  highlighted: boolean
}

type LowlightRoot = ReturnType<ReturnType<typeof createLowlight>['highlight']>
type LowlightChild = LowlightRoot['children'][number]

let lowlightInstance: ReturnType<typeof createLowlight> | null = null
const getLowlight = (): ReturnType<typeof createLowlight> =>
  (lowlightInstance ??= createLowlight(common))
export const MAX_FILE_HIGHLIGHT_CHARS = 48_000
const MAX_FILE_HIGHLIGHT_SEGMENTS = 3_000
const MAX_DIFF_HIGHLIGHT_CHARS = 24_000
const MAX_DIFF_HIGHLIGHT_LINES = 500
const MAX_DIFF_HIGHLIGHT_SEGMENTS = 4_000
const MAX_DIFF_LINE_HIGHLIGHT_SEGMENTS = 96

// A Map, not an object: fence tags are agent text, and `constructor` must not resolve.
const LANGUAGE_ALIASES = new Map([
  ['javascriptreact', 'javascript'],
  ['jsx', 'javascript'],
  ['typescriptreact', 'typescript'],
  ['tsx', 'typescript'],
  ['sh', 'bash'],
  ['shell', 'bash'],
  ['shellscript', 'bash'],
  ['zsh', 'bash'],
  ['fish', 'bash'],
  ['yml', 'yaml'],
  ['cuda-cpp', 'cpp'],
  ['glimmer-js', 'javascript'],
  ['glimmer-ts', 'typescript'],
  // lowlight has no dotenv grammar; ini covers KEY=value and # comments.
  ['dotenv', 'ini'],
  // HCL assignments, strings and comments use the bundled ini grammar on mobile.
  ['hcl', 'ini']
])

export function resolveMobileSyntaxLanguage(filePath: string, preferredLanguage?: string): string {
  const detected = detectMobileFileLanguage(filePath, preferredLanguage)
  const normalized = LANGUAGE_ALIASES.get(detected) ?? detected
  return getLowlight().registered(normalized) ? normalized : 'plaintext'
}

export function highlightMobileCode(
  code: string,
  language: string,
  maxHighlightChars = MAX_FILE_HIGHLIGHT_CHARS,
  maxHighlightSegments = MAX_FILE_HIGHLIGHT_SEGMENTS
): { segments: MobileSyntaxSegment[]; highlighted: boolean } {
  const normalizedLanguage = LANGUAGE_ALIASES.get(language) ?? language
  if (
    code.length === 0 ||
    maxHighlightChars <= 0 ||
    maxHighlightSegments <= 1 ||
    normalizedLanguage === 'plaintext' ||
    !getLowlight().registered(normalizedLanguage)
  ) {
    return { segments: [{ text: code, kind: 'plain' }], highlighted: false }
  }
  const engine = getLowlight()

  const highlightLength = getHighlightBoundary(code, maxHighlightChars)
  try {
    const tree = engine.highlight(normalizedLanguage, code.slice(0, highlightLength))
    const segments: MobileSyntaxSegment[] = []
    // Reserve one slot for the plain remainder when the AST exceeds the segment budget, keeping the highlighted prefix.
    const cursor = { consumedChars: 0, limitReached: false }
    flattenLowlightNodesInto(tree.children, 'plain', segments, maxHighlightSegments - 1, cursor)
    if (segments.length === 0) {
      return { segments: [{ text: code, kind: 'plain' }], highlighted: false }
    }
    const end = Math.min(cursor.consumedChars, highlightLength)
    const plainStart = cursor.limitReached
      ? trimSyntaxSegmentsToLineBoundary(code, segments, end)
      : highlightLength
    if (plainStart < code.length) {
      appendSegmentText(segments, code.slice(plainStart), 'plain')
    }
    const highlighted = !cursor.limitReached || segments.some((segment) => segment.kind !== 'plain')
    return { segments, highlighted }
  } catch {
    return { segments: [{ text: code, kind: 'plain' }], highlighted: false }
  }
}

const isDeleteKind = (kind: string | undefined): boolean =>
  kind === 'delete' || kind === 'removed' || kind === 'del'
const isAddKind = (kind: string | undefined): boolean => kind === 'add' || kind === 'added'

export function highlightMobileDiffLines<TLine extends { text: string; kind?: string }>(
  lines: TLine[],
  language: string
): MobileHighlightedDiffLine<TLine>[] {
  const normalizedLanguage = LANGUAGE_ALIASES.get(language) ?? language
  const engine = getLowlight()
  if (!engine.registered(normalizedLanguage) || normalizedLanguage === 'plaintext') {
    return lines.map((line) => plainHighlightedLine(line))
  }

  // Highlight diff lines per side (context+add and context+delete) and split around excluded long lines so delimiters never leak across gaps.
  const maxLineChars = Math.min(MAX_FILE_HIGHLIGHT_CHARS, 8_000)
  const eligible: number[] = []
  const excludedLines = new Set<number>()
  let hasDelete = false
  let attemptedChars = 0
  let attemptedLines = 0
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!
    // A chat edit's region break: no string or comment carries across it.
    if (line.kind === 'gap') {
      excludedLines.add(index)
      continue
    }
    if (
      attemptedLines >= MAX_DIFF_HIGHLIGHT_LINES ||
      attemptedChars + line.text.length > MAX_DIFF_HIGHLIGHT_CHARS
    ) {
      break
    }
    attemptedLines += 1
    attemptedChars += line.text.length
    if (line.text.length > maxLineChars) {
      excludedLines.add(index)
      continue
    }
    if (line.text.trim().length > 0) {
      eligible.push(index)
      if (isDeleteKind(line.kind)) {
        hasDelete = true
      }
    }
  }

  const output = lines.map((line) => plainHighlightedLine(line))
  if (eligible.length === 0) {
    return output
  }

  const budget = { segments: 0 }
  const highlightRun = (indices: number[], onlyDeletes: boolean): void => {
    // A deletion-side run keeps only its deleted rows; one with none would be lexed for nothing.
    if (onlyDeletes && !indices.some((i) => isDeleteKind(lines[i]!.kind))) {
      return
    }
    const tree = engine.highlight(normalizedLanguage, indices.map((i) => lines[i]!.text).join('\n'))
    const perLine: MobileSyntaxSegment[][] = indices.map(() => [])
    splitLowlightNodesByLine(tree.children, 'plain', perLine, { lineIndex: 0 })
    for (let i = 0; i < indices.length; i += 1) {
      const targetIndex = indices[i]!
      const line = lines[targetIndex]!
      if (onlyDeletes && !isDeleteKind(line.kind)) {
        continue
      }
      const segs = perLine[i]!
      if (
        segs.length === 0 ||
        segs.length > MAX_DIFF_LINE_HIGHLIGHT_SEGMENTS ||
        budget.segments + segs.length > MAX_DIFF_HIGHLIGHT_SEGMENTS
      ) {
        break
      }
      budget.segments += segs.length
      output[targetIndex] = { ...line, segments: segs, highlighted: true }
    }
  }
  const highlightSide = (indices: number[], onlyDeletes = false): void => {
    if (excludedLines.size === 0) {
      if (indices.length > 0) {
        highlightRun(indices, onlyDeletes)
      }
      return
    }
    let start = 0
    for (let i = 0; i < indices.length; i += 1) {
      if (i > start) {
        for (let k = indices[i - 1]! + 1; k < indices[i]!; k += 1) {
          if (excludedLines.has(k)) {
            highlightRun(indices.slice(start, i), onlyDeletes)
            start = i
            break
          }
        }
      }
    }
    if (start < indices.length) {
      highlightRun(indices.slice(start), onlyDeletes)
    }
  }

  try {
    if (hasDelete) {
      highlightSide(eligible.filter((i) => !isDeleteKind(lines[i]!.kind)))
      highlightSide(
        eligible.filter((i) => !isAddKind(lines[i]!.kind)),
        true
      )
    } else {
      highlightSide(eligible)
    }
  } catch {
    return output
  }
  return output
}

export function buildPlainMobileDiffSyntaxLines<TLine extends { text: string }>(
  lines: TLine[]
): MobileHighlightedDiffLine<TLine>[] {
  return lines.map((line) => plainHighlightedLine(line))
}

function getHighlightBoundary(code: string, maxHighlightChars: number): number {
  if (code.length <= maxHighlightChars) {
    return code.length
  }
  const boundary = code.lastIndexOf('\n', maxHighlightChars)
  return boundary > 0 ? boundary + 1 : maxHighlightChars
}

function flattenLowlightNodesInto(
  nodes: readonly LowlightChild[],
  inheritedKind: MobileSyntaxTokenKind,
  out: MobileSyntaxSegment[],
  maxSegments: number,
  cursor: { consumedChars: number; limitReached: boolean }
): void {
  for (let index = 0; index < nodes.length && !cursor.limitReached; index += 1) {
    const node = nodes[index]!
    if (node.type === 'text' && node.value) {
      if (out.length >= maxSegments && out.at(-1)?.kind !== inheritedKind) {
        cursor.limitReached = true
        return
      }
      appendSegmentText(out, node.value, inheritedKind)
      cursor.consumedChars += node.value.length
    } else if (node.type === 'element') {
      const kind = tokenKindForClasses(node.properties?.className) ?? inheritedKind
      flattenLowlightNodesInto(node.children, kind, out, maxSegments, cursor)
    }
  }
}

function splitLowlightNodesByLine(
  nodes: readonly LowlightChild[],
  inheritedKind: MobileSyntaxTokenKind,
  lines: MobileSyntaxSegment[][],
  cursor: { lineIndex: number }
): void {
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index]!
    if (node.type === 'text') {
      const value = node.value
      if (!value) {
        continue
      }
      let start = 0
      while (start <= value.length && cursor.lineIndex < lines.length) {
        const nl = value.indexOf('\n', start)
        if (nl === -1) {
          if (start < value.length) {
            appendSegmentText(lines[cursor.lineIndex]!, value.slice(start), inheritedKind)
          }
          break
        }
        if (nl > start) {
          appendSegmentText(lines[cursor.lineIndex]!, value.slice(start, nl), inheritedKind)
        }
        cursor.lineIndex += 1
        start = nl + 1
      }
      continue
    }
    if (node.type !== 'element') {
      continue
    }
    const kind = tokenKindForClasses(node.properties?.className) ?? inheritedKind
    splitLowlightNodesByLine(node.children, kind, lines, cursor)
  }
}

function appendSegmentText(
  segments: MobileSyntaxSegment[],
  text: string,
  kind: MobileSyntaxTokenKind
): void {
  if (!text) {
    return
  }
  const previous = segments.at(-1)
  if (previous?.kind === kind) {
    previous.text += text
  } else {
    segments.push({ text, kind })
  }
}

const plainHighlightedLine = <TLine extends { text: string }>(
  line: TLine
): MobileHighlightedDiffLine<TLine> => ({
  ...line,
  segments: [{ text: line.text, kind: 'plain' }],
  highlighted: false
})
