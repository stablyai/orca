// Regression test for #88854: prevents Markdown preview review annotations saved from a detached
// window from being invisible in the Main Window when the tab moves back.
import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import type { Worktree } from '#shared/worktree/types'
import type { AppState } from '../../types'
import {
  adoptSavedWorkspaceDiffComments,
  trackWorkspaceDiffCommentsWrite
} from './saved-workspace-diff-comments'

const WS_ID = 'repo-1::/work/repo-1/main'
const OTHER_WS_ID = 'repo-1::/work/repo-1/other'

function makeComment(id: string, body: string): DiffComment {
  return {
    id,
    worktreeId: WS_ID,
    filePath: 'README.md',
    lineNumber: 12,
    side: 'modified',
    body,
    createdAt: 1000,
    source: 'markdown'
  }
}

function makeWorktree(id: string, diffComments?: DiffComment[]): Worktree {
  return {
    id,
    repoId: 'repo-1',
    path: id.split('::')[1] ?? '/work',
    head: 'abc123',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: true,
    displayName: 'main',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    hostId: LOCAL_EXECUTION_HOST_ID,
    ...(diffComments ? { diffComments } : {})
  }
}

function makeState(worktrees: Worktree[]) {
  let state: Pick<AppState, 'worktreesByRepo' | 'detectedWorktreesByRepo'> = {
    worktreesByRepo: { 'repo-1': worktrees },
    detectedWorktreesByRepo: {}
  }
  const setState = (update: (s: AppState) => AppState | Partial<AppState>): void => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only worktree catalog fields.
    const current = state as unknown as AppState
    const next = update(current)
    if (next && next !== current) {
      state = {
        worktreesByRepo: next.worktreesByRepo ?? state.worktreesByRepo,
        detectedWorktreesByRepo: next.detectedWorktreesByRepo ?? state.detectedWorktreesByRepo
      }
    }
  }
  return {
    getWorktree: (id: string) => (state.worktreesByRepo['repo-1'] ?? []).find((w) => w.id === id),
    setState
  }
}

describe('adoptSavedWorkspaceDiffComments (#88854)', () => {
  it('updates diffComments on the matching worktree without modifying sibling worktrees', () => {
    const existingOther = [makeComment('other-1', 'Untouched')]
    const harness = makeState([makeWorktree(WS_ID, []), makeWorktree(OTHER_WS_ID, existingOther)])
    const incoming = [makeComment('c-1', 'Added in detached window')]

    adoptSavedWorkspaceDiffComments(harness.setState, {
      worktreeId: WS_ID,
      hostId: LOCAL_EXECUTION_HOST_ID,
      diffComments: incoming
    })

    expect(harness.getWorktree(WS_ID)?.diffComments).toEqual(incoming)
    expect(harness.getWorktree(OTHER_WS_ID)?.diffComments).toEqual(existingOther)
  })

  it('defers adopting announced diffComments while a local write for the same worktree is in flight', async () => {
    const optimistic = [makeComment('c-local', 'Optimistic local edit')]
    const announced = [makeComment('c-remote', 'Final host state')]
    const harness = makeState([makeWorktree(WS_ID, optimistic)])

    let resolveWrite: (() => void) | undefined
    const pending = new Promise<void>((resolve) => {
      resolveWrite = resolve
    })
    trackWorkspaceDiffCommentsWrite(WS_ID, pending)

    adoptSavedWorkspaceDiffComments(harness.setState, {
      worktreeId: WS_ID,
      hostId: LOCAL_EXECUTION_HOST_ID,
      diffComments: announced
    })

    // While local write is in flight, optimistic state must not be clobbered.
    expect(harness.getWorktree(WS_ID)?.diffComments).toEqual(optimistic)

    resolveWrite?.()
    await pending
    await Promise.resolve()

    expect(harness.getWorktree(WS_ID)?.diffComments).toEqual(announced)
  })
})
