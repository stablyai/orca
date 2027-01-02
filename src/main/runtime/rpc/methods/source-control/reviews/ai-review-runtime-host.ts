import { getRuntimeDesktopSurface } from '../../../../construction/runtime-desktop-surface'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { AiReviewHost } from '../../../../../ai-review/ai-review-host'

/** The review host backed by this process's runtime. */
export function runtimeAiReviewHost(runtime: OrcaRuntimeService): AiReviewHost {
  return {
    resolveTarget: (selector) => runtime.parts.commands.resolveAiReviewTarget(selector),
    readNotes: (worktreeId) =>
      runtime.parts.host.requireStore().getWorktreeMeta(worktreeId)?.diffComments,
    readInstanceId: (worktreeId) =>
      runtime.parts.host.requireStore().getWorktreeMeta(worktreeId)?.instanceId,
    // Same shape worktree.set sends: the base lets the store merge edits made while the reviewer ran.
    writeNotes: async (selector, next, base, beforeCommit) => {
      let stored = false
      try {
        await runtime.parts.workspaces.updateManagedWorktreeMeta(
          selector,
          { diffComments: next, ...(base !== undefined ? { diffCommentsBase: base } : {}) },
          undefined,
          {
            beforeCommit,
            afterCommit: () => {
              stored = true
            }
          }
        )
      } catch (error) {
        // Once the store took the notes, a failed re-read or notification is not a failed save.
        if (!stored) {
          throw error
        }
      }
    },
    notify: (title, body) => {
      getRuntimeDesktopSurface().showNotification({ title, body })
    },
    translate: (key, fallback, values) =>
      getRuntimeDesktopSurface().translateNotification?.(key, fallback, values)
  }
}
