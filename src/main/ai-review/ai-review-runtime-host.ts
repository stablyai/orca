import { getRuntimeDesktopSurface } from '../runtime/construction/runtime-desktop-surface'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { AiReviewHost } from './ai-review-host'

/** The review host backed by this process's runtime. */
export function runtimeAiReviewHost(runtime: OrcaRuntimeService): AiReviewHost {
  return {
    resolveTarget: (selector) => runtime.resolveAiReviewTarget(selector),
    readNotes: (worktreeId) => runtime.requireStore().getWorktreeMeta(worktreeId)?.diffComments,
    readInstanceId: (worktreeId) => runtime.requireStore().getWorktreeMeta(worktreeId)?.instanceId,
    // Same shape worktree.set sends: the base lets the store merge edits made while the reviewer ran.
    writeNotes: async (selector, next, base, beforeCommit) => {
      let committing = false
      try {
        await runtime.updateManagedWorktreeMeta(
          selector,
          { diffComments: next, ...(base !== undefined ? { diffCommentsBase: base } : {}) },
          undefined,
          {
            beforeCommit: () => {
              beforeCommit()
              committing = true
            }
          }
        )
      } catch (error) {
        // Past the commit the notes are stored; a failed re-read of the workspace afterwards is not
        // a failed save, and the runner counts what the store holds.
        if (!committing) {
          throw error
        }
      }
    },
    notify: (title, body) => {
      getRuntimeDesktopSurface().showNotification({ title, body })
    }
  }
}
