import { toast } from 'sonner'
import { localizeWorktreeRemovalWarning } from '@/runtime/errors/ipc-error'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  isLockedWorktreeRemovalError,
  isProvenLivePtyRemovalError,
  isStructuredSessionForceDeleteReason,
  isUncheckedWorktreeRemovalRefusal,
  readUninitializedSubmoduleFile,
  type WorktreeForceDeleteReason,
  type WorktreeOnHost
} from '#shared/worktree/removal/removal'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'

type DeleteWorktreeToastCopy = {
  title: string
  description?: string
  isDestructive: boolean
}

/** How long a failure toast that offers no destructive choice stays up. */
export const DELETE_WORKTREE_FAILURE_TOAST_MS = 10000

const shownFailureToastIds = new Map<string, string>()
let failureToastCount = 0

// Qualify by host because worktree IDs may repeat across machines.
function failureToastKey(target: WorktreeOnHost): string {
  return `delete-worktree-failure:${composeWorktreeHostIdentity(target.executionHostId ?? undefined, target.id)}`
}

/** Closes the target's last notice and returns a never-used ID: a closing toast takes a reused one with it. */
export function replaceDeleteWorktreeFailureToast(target: WorktreeOnHost): string {
  dismissDeleteWorktreeFailureToast(target)
  const key = failureToastKey(target)
  const id = `${key}:${++failureToastCount}`
  shownFailureToastIds.set(key, id)
  return id
}

/** A workspace deleted from another surface must not keep a toast offering to delete it. */
export function dismissDeleteWorktreeFailureToast(target: WorktreeOnHost): void {
  const key = failureToastKey(target)
  const id = shownFailureToastIds.get(key)
  if (id) {
    shownFailureToastIds.delete(key)
    toast.dismiss(id)
  }
}

export function getSubmoduleRemovalRefusalCopy(error: string, t: Translate = translate): string {
  const file = readUninitializedSubmoduleFile(error)
  if (file) {
    return t(
      'worktree.delete.forceReason.uninitializedSubmoduleFile',
      "Git doesn't show files in a submodule folder that isn't initialized, such as {{path}}. Force Delete permanently removes them, along with any uncommitted changes.",
      { path: file }
    )
  }
  return t(
    'auto.components.sidebar.delete.worktree.toast.submodules',
    'This workspace contains submodules, so Git deletes it only with Force Delete. Force Delete also permanently removes anything in those submodules that was never pushed: commits, local branches and stashes.'
  )
}

export function getUncheckedRemovalRefusalCopy(t: Translate = translate): string {
  return t(
    'auto.components.sidebar.delete.worktree.toast.unchecked',
    "Orca couldn't check this workspace for uncommitted changes or submodules. Force Delete permanently removes everything in its folder, including uncommitted changes and submodule work that was never pushed."
  )
}

export function getDeleteWorktreeToastCopy(
  worktreeName: string,
  forceDeleteReason: WorktreeForceDeleteReason | null,
  error: string,
  lockReason: string | null = null
): DeleteWorktreeToastCopy {
  // A session reason is stored only from the gate's proof, so it outranks any marker the text quotes.
  if (isStructuredSessionForceDeleteReason(forceDeleteReason)) {
    return {
      title: translate(
        'auto.components.sidebar.delete.worktree.toast.1d0fa5c0a5',
        'Failed to delete workspace {{value0}}',
        { value0: worktreeName }
      ),
      description:
        forceDeleteReason === 'running-agent-session-live'
          ? translate(
              'auto.components.sidebar.delete.worktree.toast.runningAgentSessionLive',
              'This workspace still has running agent sessions that Orca could not close. Force Delete will discard any work they hold.'
            )
          : translate(
              'auto.components.sidebar.delete.worktree.toast.runningAgentSession',
              'Orca could not confirm every agent session in this workspace has closed. Use Force Delete to remove it anyway.'
            ),
      isDestructive: false
    }
  }

  if (isLockedWorktreeRemovalError(error)) {
    return {
      title: translate(
        'auto.components.sidebar.delete.worktree.toast.1d0fa5c0a5',
        'Failed to delete workspace {{value0}}',
        { value0: worktreeName }
      ),
      description: lockReason
        ? translate(
            'auto.components.sidebar.delete.worktree.toast.lockedReason',
            'This workspace is locked by Git. Git reported: {{value0}}. Run git worktree unlock <worktree-path> from its repository, then retry deletion.',
            { value0: lockReason }
          )
        : translate(
            'auto.components.sidebar.delete.worktree.toast.locked',
            'This workspace is locked by Git. Run git worktree unlock <worktree-path> from its repository, then retry deletion.'
          ),
      isDestructive: false
    }
  }

  if (forceDeleteReason) {
    if (forceDeleteReason === 'orphan-directory') {
      return {
        title: translate(
          'auto.components.sidebar.delete.worktree.toast.1d0fa5c0a5',
          'Failed to delete workspace {{value0}}',
          { value0: worktreeName }
        ),
        description: translate(
          'auto.components.sidebar.delete.worktree.toast.0899ebdb28',
          'Git already forgot this workspace, but its directory is still on disk. Use Force Delete to remove the orphaned directory.'
        ),
        isDestructive: false
      }
    }
    if (forceDeleteReason === 'unstopped-pty') {
      return {
        title: translate(
          'auto.components.sidebar.delete.worktree.toast.1d0fa5c0a5',
          'Failed to delete workspace {{value0}}',
          { value0: worktreeName }
        ),
        // Distinguish proven-live terminals from unverified exits because force delete can destroy their work.
        description: isProvenLivePtyRemovalError(error)
          ? translate(
              'auto.components.sidebar.delete.worktree.toast.unstoppedPtyLive',
              'This workspace still has running terminals, so Orca stopped before deleting any files. Force Delete will kill them and discard any uncommitted work they hold.'
            )
          : translate(
              'auto.components.sidebar.delete.worktree.toast.unstoppedPty',
              'Orca could not confirm every terminal in this workspace has exited, so it stopped before deleting any files. Use Force Delete to remove it anyway.'
            ),
        isDestructive: false
      }
    }
    if (forceDeleteReason === 'submodules') {
      return {
        title: translate(
          'auto.components.sidebar.delete.worktree.toast.1d0fa5c0a5',
          'Failed to delete workspace {{value0}}',
          { value0: worktreeName }
        ),
        description: isUncheckedWorktreeRemovalRefusal(error)
          ? getUncheckedRemovalRefusalCopy()
          : getSubmoduleRemovalRefusalCopy(error),
        isDestructive: false
      }
    }
    if (forceDeleteReason === 'missing-registration') {
      return {
        title: translate(
          'auto.components.sidebar.delete.worktree.toast.1d0fa5c0a5',
          'Failed to delete workspace {{value0}}',
          { value0: worktreeName }
        ),
        description: translate(
          'auto.components.sidebar.delete.worktree.toast.905fc8efac',
          'Git already removed this workspace. Use Force Delete to clear it from Orca.'
        ),
        isDestructive: false
      }
    }
    return {
      title: translate(
        'auto.components.sidebar.delete.worktree.toast.1d0fa5c0a5',
        'Failed to delete workspace {{value0}}',
        { value0: worktreeName }
      ),
      description: translate(
        'auto.components.sidebar.delete.worktree.toast.ead7b8ee15',
        'It has changed files. Use Force Delete to delete it anyway.'
      ),
      // Dirty worktrees need cleanup guidance and force delete rather than alarming raw Git stderr.
      isDestructive: false
    }
  }

  return {
    title: translate(
      'auto.components.sidebar.delete.worktree.toast.1d0fa5c0a5',
      'Failed to delete workspace {{value0}}',
      { value0: worktreeName }
    ),
    description: localizeWorktreeRemovalWarning(error),
    isDestructive: true
  }
}
