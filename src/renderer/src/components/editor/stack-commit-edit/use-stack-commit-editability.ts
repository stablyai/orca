import { useEffect, useState } from 'react'
import { useAppStore } from '@/store'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { getRuntimeGitStackCommitEditability } from '@/runtime/source-control/git/runtime-git-stack-commit-client'
import type { StackCommitEditability } from '../../../../../shared/git/history/stack-commit-edit-types'
import {
  effectiveStackCommitOid,
  isCommitDiffTab,
  stackCommitBaseOid,
  stackCommitGitContext
} from './stack-commit-edit-context'

/** The host's answer, or why there is none yet: still asking, or the question itself failed. */
export type StackCommitEditState =
  | StackCommitEditability
  | { editable: false; reason: 'pending' }
  | { editable: false; reason: 'check-failed'; detail: string }

const NOT_A_CANDIDATE: StackCommitEditState = { editable: false, reason: 'not-in-stack' }
const PENDING: StackCommitEditState = { editable: false, reason: 'pending' }
const editabilityReads = new Map<string, Promise<StackCommitEditState>>()

/** Editability can change whenever HEAD moves or a merge/rebase starts or ends. */
function editabilityKey(file: OpenFile, filePath: string, headKey: string): string {
  return JSON.stringify([
    file.worktreeId,
    file.runtimeEnvironmentId ?? null,
    effectiveStackCommitOid(file),
    filePath,
    headKey
  ])
}

export function forgetStackCommitEditability(): void {
  editabilityReads.clear()
}

/** Joins this tab's current read, or starts one; a save asks the same question the editor did. */
export function readStackCommitEditability(
  file: OpenFile,
  filePath: string
): Promise<StackCommitEditState> {
  const state = useAppStore.getState()
  if (!isCommitDiffTab(file)) {
    return Promise.resolve(NOT_A_CANDIDATE)
  }
  const key = editabilityKey(file, filePath, headKeyOf(state, file.worktreeId))
  let read = editabilityReads.get(key)
  if (!read) {
    read = getRuntimeGitStackCommitEditability(stackCommitGitContext(state, file), {
      commitOid: effectiveStackCommitOid(file)!,
      filePath,
      baseOid: stackCommitBaseOid(state, file.worktreeId)
    }).catch((error: unknown): StackCommitEditState => {
      // A failed check is not an answer; the next open or save asks again.
      editabilityReads.delete(key)
      return {
        editable: false,
        reason: 'check-failed',
        detail: error instanceof Error ? error.message : String(error)
      }
    })
    editabilityReads.set(key, read)
  }
  return read
}

function headKeyOf(state: ReturnType<typeof useAppStore.getState>, worktreeId: string): string {
  return JSON.stringify([
    state.gitStatusHeadByWorktree[worktreeId] ?? null,
    state.gitConflictOperationByWorktree[worktreeId] ?? null,
    stackCommitBaseOid(state, worktreeId)
  ])
}

/**
 * Whether `filePath` in this commit-diff tab's commit can be edited and saved as a stack rewrite.
 * Read-only until the host answers; `null` file means not a candidate.
 */
export function useStackCommitEditability(
  file: OpenFile | null,
  filePath: string | null
): StackCommitEditState {
  const worktreeId = file?.worktreeId ?? ''
  const headKey = useAppStore((state) => (worktreeId ? headKeyOf(state, worktreeId) : ''))
  const candidate = file && filePath && isCommitDiffTab(file) ? file : null
  const key = candidate && filePath ? editabilityKey(candidate, filePath, headKey) : null
  const viewKey = candidate && filePath ? `${candidate.id}\0${filePath}` : null
  const [answer, setAnswer] = useState<{
    key: string
    viewKey: string
    value: StackCommitEditState
  } | null>(null)

  useEffect(() => {
    if (!candidate || !key || !filePath) {
      return
    }
    let current = true
    void readStackCommitEditability(candidate, filePath).then((value) => {
      if (current && viewKey) {
        setAnswer({ key, viewKey, value })
      }
    })
    return () => {
      current = false
    }
  }, [candidate, filePath, key, viewKey])

  // While a moved HEAD is rechecked, the view keeps its last answer instead of flickering read-only.
  if (!candidate) {
    return NOT_A_CANDIDATE
  }
  return answer && (answer.key === key || answer.viewKey === viewKey) ? answer.value : PENDING
}
