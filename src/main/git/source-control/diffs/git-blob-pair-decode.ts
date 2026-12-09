import type { GitDiffEncodingOptions } from '../../../../shared/git/diff/git-diff-encoding'
import type { GitBlobReadResult } from './git-blob-read'
import { decodeLegacyGitDiffTexts } from './git-diff-text-encoding'

/** One encoding for both sides of a diff, so an unchanged line never decodes differently. */
export async function decodeGitBlobPair(
  sides: readonly [GitBlobReadResult, GitBlobReadResult],
  options: GitDiffEncodingOptions
): Promise<[GitBlobReadResult, GitBlobReadResult]> {
  const [left, right] = sides
  if (!left.legacyText && !right.legacyText) {
    return [left, right]
  }
  const [leftText, rightText] = await decodeLegacyGitDiffTexts(
    [left.legacyText?.bytes, right.legacyText?.bytes],
    options
  )
  return [withLegacyText(left, leftText), withLegacyText(right, rightText)]
}

function withLegacyText(
  { legacyText, ...blob }: GitBlobReadResult,
  text: string | undefined
): GitBlobReadResult {
  if (!legacyText || text === undefined) {
    return blob
  }
  const { utf8DiskSignature } = legacyText
  return { ...blob, content: text, ...(utf8DiskSignature ? { utf8DiskSignature } : {}) }
}
