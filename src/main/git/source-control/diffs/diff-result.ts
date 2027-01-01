import { setImmediate } from 'node:timers/promises'
import { gitDiffExceedsTransportBudget } from '#shared/git/diff/git-diff-transport-budget'
import type { GitDiffResult } from '#shared/git/diff/git-diff-compare-types'
import { getLargeDiffRenderLimit } from '#shared/source-control/diff/large-diff-render-limit'
import {
  IMAGE_AND_PDF_PREVIEW_MIME_TYPES,
  filePreviewExtension,
  isRasterImageOrPdfPath
} from '#shared/file-preview/file-preview-kind'
import type { GitBlobReadResult } from './git-blob-read'
import { decodeGitDiffTextAs, type LegacyGitDiffText } from './git-diff-text-encoding'

type Sides = [original: GitBlobReadResult | undefined, modified: GitBlobReadResult | undefined]

/** chardet names a file ISO until it sees a byte in 0x80-0x9F, which is punctuation only in the Windows variant. */
const WINDOWS_VARIANTS: Readonly<Partial<Record<string, string>>> = {
  iso88591: 'windows1252',
  iso88592: 'windows1250',
  iso88597: 'windows1253',
  iso88598: 'windows1255'
}
const C1_CONTROL = /[\u0080-\u009F]/
const LINE_SCAN_CHUNK_BYTES = 64 * 1024

async function readAs(side: GitBlobReadResult, encoding: string): Promise<string | undefined> {
  return side.legacy?.encoding === encoding
    ? side.content
    : side.legacy && decodeGitDiffTextAs(side.legacy.bytes, encoding)
}

type LegacyLine = { raw: string; text: string }

/** Lines with bytes above ASCII, without their ending: converting only the line endings changes no text. */
async function* nonAsciiLines(bytes: Buffer, content: string): AsyncGenerator<LegacyLine> {
  let start = 0
  let textStart = 0
  let ascii = true
  for (let index = 0; index <= bytes.length; index++) {
    if (index % LINE_SCAN_CHUNK_BYTES === LINE_SCAN_CHUNK_BYTES - 1) {
      await setImmediate()
    }
    if (index < bytes.length && bytes[index] !== 0x0a) {
      ascii &&= bytes[index] < 0x80
      continue
    }
    const newline = content.indexOf('\n', textStart)
    const textEnd = newline === -1 ? content.length : newline
    if (!ascii) {
      const ending = bytes[index - 1] === 0x0d ? 1 : 0
      yield {
        raw: bytes.toString('latin1', start, index - ending),
        text: content.slice(textStart, textEnd - ending)
      }
    }
    start = index + 1
    textStart = textEnd + 1
    ascii = true
  }
}

async function guessesDisagreeOnSharedLine(
  left: LegacyGitDiffText & { bytes: Buffer },
  right: LegacyGitDiffText & { bytes: Buffer }
): Promise<boolean> {
  const leftTexts = new Map<string, string>()
  for await (const { raw, text } of nonAsciiLines(left.bytes, left.text ?? '')) {
    leftTexts.set(raw, text)
  }
  for await (const { raw, text } of nonAsciiLines(right.bytes, right.text ?? '')) {
    const leftText = leftTexts.get(raw)
    if (leftText !== undefined && leftText !== text) {
      return true
    }
  }
  return false
}

/** Each side guessed its encoding alone, and one with only a few old characters guesses wrong or not at all.
 *  It is read like the surer side if it has no guess, or if the guesses read the same bytes of a shared line differently.
 *  Otherwise the file may have been converted, and each side keeps its own guess. */
async function withOneLegacyEncoding([original, modified]: Sides): Promise<Sides> {
  const [left, right] = [original?.legacy, modified?.legacy]
  if (!original || !modified || !left || !right || left.encoding === right.encoding) {
    return [original, modified]
  }
  const [leftEvidence, rightEvidence] = [left.evidence ?? 0, right.evidence ?? 0]
  if (leftEvidence === rightEvidence) {
    return [original, modified]
  }
  // Over the render limit no text is shown.
  const [originalContent, modifiedContent] = [original.content, modified.content]
  if (getLargeDiffRenderLimit({ originalContent, modifiedContent }).limited) {
    return [original, modified]
  }
  if (left.encoding && right.encoding && !(await guessesDisagreeOnSharedLine(left, right))) {
    return [original, modified]
  }
  const surer = leftEvidence > rightEvidence ? left : right
  for (const encoding of [surer.encoding, WINDOWS_VARIANTS[surer.encoding ?? '']]) {
    if (!encoding) {
      break
    }
    const leftText = await readAs(original, encoding)
    const rightText = await readAs(modified, encoding)
    if (leftText === undefined || rightText === undefined) {
      break
    }
    if (!C1_CONTROL.test(leftText) && !C1_CONTROL.test(rightText)) {
      return [
        { ...original, content: leftText },
        { ...modified, content: rightText }
      ]
    }
  }
  return [original, modified]
}

export async function buildBlobDiffResult(
  ownOriginal: GitBlobReadResult | undefined,
  ownModified: GitBlobReadResult | undefined,
  filePath: string,
  maxContentBytes: number | undefined,
  modifiedDeleted = false
): Promise<GitDiffResult> {
  const [original, modified] = await withOneLegacyEncoding([ownOriginal, ownModified])
  const render = (usePointers: boolean): GitDiffResult => {
    const left = usePointers ? original?.lfsPointer : undefined
    const right = usePointers ? modified?.lfsPointer : undefined
    const result = buildDiffResult(
      left ?? original?.content ?? '',
      right ?? modified?.content ?? '',
      left === undefined && original?.isBinary === true,
      right === undefined && modified?.isBinary === true,
      filePath,
      original?.tooLarge === true || modified?.tooLarge === true
    )
    return result.kind === 'binary' && modifiedDeleted
      ? { ...result, modifiedDeleted: true }
      : result
  }
  if (!original?.lfsPointer && !modified?.lfsPointer) {
    return render(false)
  }
  // A partial preview must not replace readable text, including a pointer whose object is missing.
  if (
    !isRasterImageOrPdfPath(filePath) ||
    (original?.exists && !original.isBinary) ||
    (modified?.exists && !modified.isBinary)
  ) {
    return render(true)
  }
  const preview = render(false)
  // A paired client may still be able to open the original diff without the cached previews.
  if (maxContentBytes !== undefined && gitDiffExceedsTransportBudget(preview, maxContentBytes)) {
    return render(true)
  }
  return preview
}

/** Throws when the modified side could not be read: an empty text side would show every line as removed. */
export async function buildReadableBlobDiffResult(
  original: GitBlobReadResult,
  modified: GitBlobReadResult,
  filePath: string,
  maxContentBytes: number | undefined,
  compareAgainstHead: boolean
): Promise<GitDiffResult> {
  const result = await buildBlobDiffResult(
    original,
    modified,
    filePath,
    maxContentBytes,
    !modified.exists && !modified.failed
  )
  if (result.kind !== 'text') {
    return result
  }
  // Changes mode (compareAgainstHead) shows the editor's own text, so it still needs the HEAD side.
  if (modified.failed && !compareAgainstHead) {
    throw new Error(
      `Could not read ${filePath}. Another program may be using it, or Orca may lack permission.`
    )
  }
  if (!result.largeDiffRenderLimit && modified.diskBaseline) {
    Object.assign(result, await modified.diskBaseline())
  }
  if (modified.isSymlink) {
    result.modifiedIsSymlink = true
  }
  return result
}

export function buildDiffResult(
  originalContent: string,
  modifiedContent: string,
  originalIsBinary: boolean,
  modifiedIsBinary: boolean,
  filePath?: string,
  /** A side was over the read cap rather than proven binary. */
  tooLarge = false
): GitDiffResult {
  if (originalIsBinary || modifiedIsBinary) {
    const mimeType = filePath
      ? IMAGE_AND_PDF_PREVIEW_MIME_TYPES[filePreviewExtension(filePath)]
      : undefined
    const sides = originalIsBinary
      ? { originalIsBinary: true as const, modifiedIsBinary }
      : { originalIsBinary: false, modifiedIsBinary: true as const }
    return {
      kind: 'binary',
      // Previews decode content as base64, so a text side (symlink target, LFS pointer) must not reach them.
      originalContent: mimeType && !originalIsBinary ? '' : originalContent,
      modifiedContent: mimeType && !modifiedIsBinary ? '' : modifiedContent,
      ...sides,
      // Why: renderer still checks legacy `isImage` before previewing, so set it for PDFs too until the contract is renamed.
      ...(mimeType ? { isImage: true, mimeType } : {}),
      ...(tooLarge ? { tooLarge: true } : {})
    }
  }

  // Why: over the render limit, return metadata instead of huge text so the renderer can show fallback UI.
  const largeDiffRenderLimit = getLargeDiffRenderLimit({ originalContent, modifiedContent })
  if (largeDiffRenderLimit.limited) {
    return {
      kind: 'text',
      originalContent: '',
      modifiedContent: '',
      originalIsBinary: false,
      modifiedIsBinary: false,
      largeDiffRenderLimit
    }
  }

  return {
    kind: 'text',
    originalContent,
    modifiedContent,
    originalIsBinary: false,
    modifiedIsBinary: false
  }
}
