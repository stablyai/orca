import { processFile, type ChangeTypes, type FileDiffMetadata } from '@pierre/diffs'
import type {
  NativeChatEditFile,
  NativeChatEditLine
} from '../../../../../../shared/native-chat/tools/native-chat-edit-model'
import { nativeChatEditFilePatchText } from '../../../../../../shared/native-chat/tools/native-chat-edit-cards'

type EditFileDiff = { diff: FileDiffMetadata; showLineNumbers: boolean }
type Region = NativeChatEditLine[]
type HunkStart = { oldStart: number; newStart: number }

const CHANGE_TYPES: Record<NativeChatEditFile['changeKind'], ChangeTypes> = {
  added: 'new',
  deleted: 'deleted',
  edited: 'change',
  renamed: 'rename-changed'
}

const inlineDiffs = new WeakMap<NativeChatEditFile, EditFileDiff>()
const splitDiffs = new WeakMap<NativeChatEditFile, EditFileDiff>()
let nextCacheKey = 0

const oldSide = (region: Region): Region => region.filter((line) => line.kind !== 'add')
const newSide = (region: Region): Region => region.filter((line) => line.kind !== 'del')

function splitRegions(lines: readonly NativeChatEditLine[]): Region[] {
  const regions: Region[] = [[]]
  for (const line of lines) {
    if (line.kind === 'gap') {
      regions.push([])
    } else {
      regions.at(-1)!.push(line)
    }
  }
  return regions.filter((region) => region.length > 0)
}

function lineNumbers(
  lines: readonly NativeChatEditLine[],
  side: 'oldLineNumber' | 'newLineNumber'
): number[] | null {
  const numbers: number[] = []
  for (const line of lines) {
    const number = line[side]
    if (number === null) {
      return null
    }
    numbers.push(number)
  }
  return numbers
}

/** Real hunk starts, or null when positions are unknown or out of order, which a patch cannot hold. */
function knownStarts(regions: readonly Region[]): HunkStart[] | null {
  const starts: HunkStart[] = []
  let oldEnd = 0
  let newEnd = 0
  for (const region of regions) {
    const oldNumbers = lineNumbers(oldSide(region), 'oldLineNumber')
    const newNumbers = lineNumbers(newSide(region), 'newLineNumber')
    if (!oldNumbers || !newNumbers) {
      return null
    }
    const firstOld = oldNumbers[0]
    const firstNew = newNumbers[0]
    // A one-sided region's empty side resumes past as many unchanged lines as the other side skipped.
    const oldStart = firstOld ?? oldEnd + ((firstNew ?? newEnd) - newEnd)
    const newStart = firstNew ?? newEnd + (oldStart - oldEnd)
    if (oldStart <= oldEnd || newStart <= newEnd) {
      return null
    }
    starts.push({ oldStart, newStart })
    oldEnd = oldStart + oldNumbers.length - 1
    newEnd = newStart + newNumbers.length - 1
  }
  return starts
}

/** Positions for rows with none; one skipped line between regions keeps their break visible. */
function syntheticStarts(regions: readonly Region[]): HunkStart[] {
  let oldNext = 1
  let newNext = 1
  return regions.map((region) => {
    const start = { oldStart: oldNext, newStart: newNext }
    oldNext += oldSide(region).length + 1
    newNext += newSide(region).length + 1
    return start
  })
}

// A side with no rows names the line before it, as `diff -u` does.
const hunkRange = (start: number, count: number): string =>
  `${count === 0 ? Math.max(0, start - 1) : start},${count}`

function patchText(regions: readonly Region[], starts: readonly HunkStart[]): string {
  // The parser reads a leading hunk as file header unless real headers come first.
  const out = ['--- file', '+++ file']
  for (const [index, region] of regions.entries()) {
    const { oldStart, newStart } = starts[index]!
    const oldRange = hunkRange(oldStart, oldSide(region).length)
    const newRange = hunkRange(newStart, newSide(region).length)
    out.push(`@@ -${oldRange} +${newRange} @@`, nativeChatEditFilePatchText(region))
  }
  return `${out.join('\n')}\n`
}

/** A card's rows as the diff library's file model; cached per file so re-renders reuse its highlight. */
export function nativeChatEditFileDiff(
  file: NativeChatEditFile,
  split = false
): EditFileDiff | null {
  const converted = split ? splitDiffs : inlineDiffs
  const cached = converted.get(file)
  if (cached) {
    return cached
  }
  const regions = splitRegions(file.lines)
  const known = file.lineNumbersKnown ? knownStarts(regions) : null
  const parsed =
    regions.length > 0 &&
    processFile(patchText(regions, known ?? syntheticStarts(regions)), {
      cacheKey: `native-chat-edit:${nextCacheKey++}`,
      // Align similar lines across panes. Inline cards keep the original patch order.
      disableLineMatching: !split
    })
  if (!parsed) {
    return null
  }
  const result = {
    diff: {
      ...parsed,
      name: file.path,
      prevName: file.oldPath ?? undefined,
      type: CHANGE_TYPES[file.changeKind]
    },
    showLineNumbers: known !== null
  }
  converted.set(file, result)
  return result
}
