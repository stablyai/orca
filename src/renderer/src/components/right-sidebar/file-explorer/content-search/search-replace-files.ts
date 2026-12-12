import {
  getOpenFilesForExternalFileChange,
  notifyEditorExternalFileChange,
  requestEditorSaveQuiesce,
  type EditorPathMutationTarget
} from '@/components/editor/autosave/editor-autosave'
import { readRuntimeFileContent } from '@/runtime/files/reads/runtime-file-read-client'
import { writeRuntimeFile } from '@/runtime/files/mutations/runtime-file-mutation-client'
import { useAppStore } from '@/store'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { getDiskBaselineSignature } from '../../../../../../shared/file-write/disk-baseline-signature'
import type { SearchFileResult } from '../../../../../../shared/file-search/code-search-types'
import type { FileExplorerOperationGuard } from '../navigation/file-explorer-operation-owner'
import {
  replaceInText,
  searchMatchTarget,
  type CompiledSearchReplace,
  type SearchReplaceTarget
} from './search-replace-text'

export type SearchReplaceFileOutcome =
  | { kind: 'replaced'; count: number }
  | { kind: 'stale' }
  | { kind: 'dirty' }
  | { kind: 'notUtf8' }
  | { kind: 'unverifiable' }
  | { kind: 'failed'; message: string }

export type SearchReplaceFileJob = {
  fileResult: SearchFileResult
  /** Defaults to every match the search listed for the file. */
  targets?: readonly SearchReplaceTarget[]
}

export type SearchReplaceContext = {
  worktreeId: string
  worktreePath: string
  runtimeEnvironmentId: string | null
  guard: FileExplorerOperationGuard
  compiled: CompiledSearchReplace
}

const REPLACE_FILE_CONCURRENCY = 4

/** A retained draft that differs from the text the tab last read from disk is unsaved too. */
function hasUnsavedDraft(file: OpenFile, draft: string | undefined): boolean {
  if (draft === undefined) {
    return false
  }
  return (
    file.lastKnownDiskSignature === undefined ||
    getDiskBaselineSignature(draft) !== file.lastKnownDiskSignature
  )
}

function tabsBlockReplacement(target: EditorPathMutationTarget): boolean {
  const state = useAppStore.getState()
  return getOpenFilesForExternalFileChange(state.openFiles, target).some(
    (file) => file.isDirty || hasUnsavedDraft(file, state.editorDrafts[file.id])
  )
}

async function replaceInSearchFile(
  context: SearchReplaceContext,
  job: SearchReplaceFileJob
): Promise<SearchReplaceFileOutcome> {
  const { fileResult } = job
  const mutationTarget: EditorPathMutationTarget = {
    worktreeId: context.worktreeId,
    worktreePath: context.worktreePath,
    relativePath: fileResult.relativePath,
    runtimeEnvironmentId: context.runtimeEnvironmentId
  }
  // Why: writing under an unsaved tab would strand its draft against newer disk content.
  if (tabsBlockReplacement(mutationTarget)) {
    return { kind: 'dirty' }
  }
  let release: (() => void) | undefined
  try {
    release = await requestEditorSaveQuiesce(mutationTarget)
    const readRoute = context.guard.assertCurrent()
    const file = await readRuntimeFileContent({
      target: readRoute.target,
      filePath: fileResult.filePath,
      relativePath: fileResult.relativePath,
      worktreeId: context.worktreeId,
      connectionId: readRoute.connectionId
    })
    if (file.isBinary) {
      return { kind: 'stale' }
    }
    // Why: reads decode as UTF-8, so writing back a lossy decode would corrupt other encodings.
    if (file.content.includes('\uFFFD')) {
      return { kind: 'notUtf8' }
    }
    const targets =
      job.targets ?? fileResult.matches.map((match) => searchMatchTarget(match, context.compiled))
    if (targets.some((target) => target.text === null || target.replacement === null)) {
      return { kind: 'unverifiable' }
    }
    const next = replaceInText(file.content, context.compiled, targets)
    if (next.count === 0) {
      return { kind: 'stale' }
    }
    // Why: quiesce holds autosave only; the user can type while the read is in flight.
    if (tabsBlockReplacement(mutationTarget)) {
      return { kind: 'dirty' }
    }
    const writeRoute = context.guard.assertCurrent()
    const result = await writeRuntimeFile(
      { ...writeRoute, worktreeId: context.worktreeId, worktreePath: context.worktreePath },
      fileResult.filePath,
      next.content,
      undefined,
      // Why: refuse instead of overwriting a change made after this read.
      {
        expectedSignature: getDiskBaselineSignature(file.content),
        requireLosslessUtf8: true
      }
    )
    if (!result.ok) {
      return result.diskConflict === 'not-utf8' ? { kind: 'notUtf8' } : { kind: 'stale' }
    }
    notifyEditorExternalFileChange(mutationTarget)
    return { kind: 'replaced', count: next.count }
  } catch (error) {
    return { kind: 'failed', message: error instanceof Error ? error.message : String(error) }
  } finally {
    release?.()
  }
}

export type SearchReplaceSummary = {
  replacedCount: number
  replacedFiles: number
  dirtyFiles: string[]
  staleFiles: string[]
  notUtf8Files: string[]
  unverifiableFiles: string[]
  failures: { relativePath: string; message: string }[]
}

export async function replaceInSearchFiles(
  context: SearchReplaceContext,
  jobs: readonly SearchReplaceFileJob[]
): Promise<SearchReplaceSummary> {
  const summary: SearchReplaceSummary = {
    replacedCount: 0,
    replacedFiles: 0,
    dirtyFiles: [],
    staleFiles: [],
    notUtf8Files: [],
    unverifiableFiles: [],
    failures: []
  }
  let nextJob = 0
  const worker = async (): Promise<void> => {
    while (nextJob < jobs.length) {
      const job = jobs[nextJob++]
      const outcome = await replaceInSearchFile(context, job)
      if (outcome.kind === 'replaced') {
        summary.replacedCount += outcome.count
        summary.replacedFiles += 1
      } else if (outcome.kind === 'dirty') {
        summary.dirtyFiles.push(job.fileResult.relativePath)
      } else if (outcome.kind === 'stale') {
        summary.staleFiles.push(job.fileResult.relativePath)
      } else if (outcome.kind === 'notUtf8') {
        summary.notUtf8Files.push(job.fileResult.relativePath)
      } else if (outcome.kind === 'unverifiable') {
        summary.unverifiableFiles.push(job.fileResult.relativePath)
      } else if (outcome.kind === 'failed') {
        summary.failures.push({
          relativePath: job.fileResult.relativePath,
          message: outcome.message
        })
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(REPLACE_FILE_CONCURRENCY, jobs.length) }, worker))
  return summary
}
