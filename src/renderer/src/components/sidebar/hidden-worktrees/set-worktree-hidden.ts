import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import {
  isRuntimeOwnedSshTargetId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { Worktree } from '../../../../../shared/worktree/types'

export type HiddenWorktreeTarget = Pick<Worktree, 'id' | 'hostId'>

type HideableWorktree = Pick<Worktree, 'id' | 'hostId' | 'isArchived' | 'runtimeOwnerEnvironmentId'>

/**
 * A git worktree whose metadata this computer keeps (local or one of its SSH hosts). A paired
 * server keeps its own, and an older one drops the stamp while still answering ok.
 */
export function canHideWorktreeHere(worktree: HideableWorktree): boolean {
  if (worktree.isArchived || parseWorkspaceKey(worktree.id)?.type === 'folder') {
    return false
  }
  if (worktree.runtimeOwnerEnvironmentId?.trim()) {
    return false
  }
  const host = parseExecutionHostId(worktree.hostId ?? LOCAL_EXECUTION_HOST_ID)
  return (
    host !== null &&
    host.kind !== 'runtime' &&
    !(host.kind === 'ssh' && isRuntimeOwnedSshTargetId(host.targetId))
  )
}

function hostOf(target: HiddenWorktreeTarget): ExecutionHostId {
  return target.hostId ?? LOCAL_EXECUTION_HOST_ID
}

async function writeHidden(
  targets: readonly HiddenWorktreeTarget[],
  hiddenAt: number | null
): Promise<HiddenWorktreeTarget[]> {
  const { updateWorktreeMeta } = useAppStore.getState()
  const results = await Promise.all(
    targets.map((target) =>
      updateWorktreeMeta(target.id, { hiddenAt }, { executionHostId: hostOf(target) })
    )
  )
  return targets.filter((_, index) => results[index].ok)
}

/** Undoes only this toast's hide: one shown since, or hidden again by a newer hide, is left alone. */
async function undoHide(
  targets: readonly HiddenWorktreeTarget[],
  hiddenAt: number,
  name: string
): Promise<void> {
  const state = useAppStore.getState()
  const rows = targets.map((target) => state.getKnownWorktreeById(target.id, hostOf(target)))
  // Removed meanwhile: nothing is left to show, which is not a failure.
  if (rows.every((row) => row === undefined)) {
    toast.info(
      translate('sidebar.hiddenWorktrees.undoGone', '{{name}} was removed from Orca.', { name })
    )
    return
  }
  const present = targets.filter((_, index) => rows[index]?.hiddenAt === hiddenAt)
  if ((await writeHidden(present, null)).length < present.length) {
    toast.error(
      translate('sidebar.hiddenWorktrees.showFailed', "Couldn't show {{name}} again.", { name })
    )
  }
}

/**
 * Hides or shows workspaces in the sidebar; the checkout, branch, terminals and agents stay. One
 * call covers a multi-selection, so one toast and one Undo cover all of it.
 */
export async function setWorktreesHidden(
  targets: readonly HiddenWorktreeTarget[],
  hidden: boolean,
  name: string
): Promise<boolean> {
  if (targets.length === 0) {
    return true
  }
  const hiddenAt = hidden ? Date.now() : null
  const written = await writeHidden(targets, hiddenAt)
  if (written.length < targets.length) {
    toast.error(
      hidden
        ? translate('sidebar.hiddenWorktrees.hideFailed', "Couldn't hide {{name}}.", { name })
        : translate('sidebar.hiddenWorktrees.showFailed', "Couldn't show {{name}} again.", {
            name
          })
    )
  }
  if (hiddenAt !== null && written.length > 0) {
    toast.success(translate('sidebar.hiddenWorktrees.hidden', '{{name}} hidden', { name }), {
      description: translate(
        'sidebar.hiddenWorktrees.hiddenDescription',
        'Its terminals and agents keep running. Show it again from Hidden workspaces below the list.'
      ),
      action: {
        label: translate('sidebar.hiddenWorktrees.undo', 'Undo'),
        onClick: () => void undoHide(written, hiddenAt, name)
      }
    })
  }
  return written.length === targets.length
}
