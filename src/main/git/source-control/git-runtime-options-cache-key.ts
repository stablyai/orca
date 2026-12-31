import { gitDiffEncodingKey } from '#shared/git/diff/git-diff-encoding'
import { isRasterImageOrPdfPath } from '#shared/file-preview/file-preview-kind'
import type { GitDiffReadOptions } from './diffs/git-blob-read'
import type { GitRuntimeOptions } from '../command-runner/git-runtime-options'

export function gitRuntimeOptionsKey(options: GitRuntimeOptions): readonly unknown[] {
  return [options.wslDistro ?? null]
}

export function gitDiffReadOptionsKey(
  filePath: string,
  options: GitDiffReadOptions
): readonly unknown[] {
  return [
    gitDiffEncodingKey(options),
    isRasterImageOrPdfPath(filePath) ? (options.maxContentBytes ?? null) : null,
    ...gitRuntimeOptionsKey(options)
  ]
}
