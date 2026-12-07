import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  isLockedWorktreeRemovalError,
  isProvenLivePtyRemovalError,
  isStructuredSessionForceDeleteReason,
  type WorktreeForceDeleteReason
} from '../../../../../../shared/worktree/removal/removal'
import {
  describeWorkspaceProcesses,
  type NestedWorkspaceProcessesRefusal,
  type WorkspaceProcess
} from '../../../../../../shared/worktree/removal/workspace-processes-refusal'
export type DeleteWorktreeToastCopy = {
  title: string
  description?: string
  isDestructive: boolean
}

export function getSubmoduleRemovalRefusalCopy(t: Translate = translate): string {
  return t(
    'auto.components.sidebar.delete.worktree.toast.submodules',
    'This workspace contains submodules, so Git deletes it only with Force Delete. Force Delete also permanently removes anything in those submodules that was never pushed: commits, local branches and stashes.'
  )
}

export function getDeleteWorktreeToastCopy(
  worktreeName: string,
  forceDeleteReason: WorktreeForceDeleteReason | null,
  error: string,
  lockReason: string | null = null,
  workspaceProcesses: readonly WorkspaceProcess[] = [],
  workspaceProcessesNested: NestedWorkspaceProcessesRefusal | null = null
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

  // Proof of processes outranks lock text a listed command name could contain.
  if (forceDeleteReason === 'running-workspace-processes') {
    return {
      title: translate(
        'auto.components.sidebar.delete.worktree.toast.1d0fa5c0a5',
        'Failed to delete workspace {{value0}}',
        { value0: worktreeName }
      ),
      description: [
        translate(
          'auto.components.sidebar.delete.worktree.toast.workspaceProcesses',
          "Processes outside Orca's terminals are still running in this workspace: {{value0}}. They can write into the folder while it is deleted, so Orca did not delete it.",
          {
            value0: describeWorkspaceProcesses(workspaceProcesses, {
              unnamed: translate(
                'auto.components.sidebar.delete.worktree.toast.workspaceProcessUnnamed',
                'process'
              ),
              more: (count) =>
                ` ${translate(
                  'auto.components.sidebar.delete.worktree.toast.workspaceProcessesMore',
                  'and {{value0}} more',
                  { value0: count }
                )}`
            })
          }
        ),
        ...describeNestedWorkspaceProcessesRefusal(workspaceProcessesNested)
      ].join(' '),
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
        description: getSubmoduleRemovalRefusalCopy(),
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
    description: error,
    isDestructive: true
  }
}

/** Where a nested delete stopped and which branches the nested workspaces it already deleted kept. */
function describeNestedWorkspaceProcessesRefusal(
  nested: NestedWorkspaceProcessesRefusal | null
): string[] {
  if (!nested) {
    return []
  }
  return [
    ...(nested.childPath
      ? [
          translate(
            'auto.components.sidebar.delete.worktree.toast.workspaceProcessesNestedChild',
            'Orca stopped while deleting the nested workspace {{value0}}.',
            { value0: nested.childPath }
          )
        ]
      : []),
    ...(nested.keptBranches.length > 0
      ? [
          translate(
            'auto.components.sidebar.delete.worktree.toast.workspaceProcessesNestedKept',
            'Branches kept from nested workspaces already deleted: {{value0}}.',
            { value0: nested.keptBranches.join(', ') }
          )
        ]
      : [])
  ]
}
