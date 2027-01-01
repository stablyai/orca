import type { DiffSection } from '@/components/editor/diff/sections/diff-section-types'
import {
  getStoredTextDiffContent,
  getStoredTextDiffResult
} from '@/components/editor/diff/large-files/large-diff-section-content'
import { getPRFileContentsRenderLimit } from '@/components/github/pr-file-diff-mapping'
import type { GitDiffResult } from '#shared/git/diff/git-diff-compare-types'
import type { GitHubPRFileContents } from '#shared/github/pull-requests/pull-request-types'

/** How loading one file's diff ended. */
export type PRFileDiffOutcome = {
  result: GitDiffResult
  resultContents?: GitHubPRFileContents
  error?: string
}

export function binaryPRFileDiff(): PRFileDiffOutcome {
  return {
    result: {
      kind: 'binary',
      originalContent: '',
      modifiedContent: '',
      originalIsBinary: true,
      modifiedIsBinary: true
    }
  }
}

export function failedPRFileDiff(error: string): PRFileDiffOutcome {
  return {
    result: {
      kind: 'text',
      originalContent: '',
      modifiedContent: '',
      originalIsBinary: false,
      modifiedIsBinary: false
    },
    error
  }
}

/** The fields a section gets once its diff is loaded or has failed. */
export function settledDiffSectionFields({
  result,
  resultContents,
  error
}: PRFileDiffOutcome): Partial<DiffSection> {
  const largeDiffRenderLimit =
    !error && result.kind === 'text' && resultContents
      ? getPRFileContentsRenderLimit(resultContents)
      : null
  const storedContent = getStoredTextDiffContent(result, largeDiffRenderLimit)
  const storedResult = getStoredTextDiffResult(result, largeDiffRenderLimit)
  return {
    diffResult: storedResult,
    originalContent: storedContent.originalContent,
    modifiedContent: storedContent.modifiedContent,
    loading: false,
    error,
    largeDiffRenderLimit
  }
}

/** The sections with one of them back at loading, without its old diff or error. */
export function withDiffSectionReloading(sections: DiffSection[], index: number): DiffSection[] {
  return sections.map((section, sectionIndex) =>
    sectionIndex === index
      ? {
          ...section,
          diffResult: null,
          originalContent: '',
          modifiedContent: '',
          loading: true,
          error: undefined,
          largeDiffRenderLimit: null
        }
      : section
  )
}
