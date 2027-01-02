// @protected-copy scope=file
import { createElement, Fragment, type ReactNode } from 'react'
import { toast, type Action } from 'sonner'
import { translate } from '@/i18n/i18n'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import {
  preservedBranchCleanupScopeKey,
  type PreservedBranchCleanup
} from '#shared/git/branches/preserved-branch-cleanup'
import type { RemoveWorktreeResult } from '#shared/worktree/create-types'
import { isolateBidi } from './preserved-branch-force-delete-failure'

export type BranchRecoveryScope = Pick<
  PreservedBranchCleanup,
  'worktreeId' | 'hostId' | 'runtimeEnvironmentId'
>

/** Sonner closes a notice when its button is clicked; this one keeps the commit ID on screen until it is copied. */
export function copyCommitIdAction(toastId: string, head: string): Action {
  let copying = false
  return {
    label: translate('workspaceDeletion.copyCommitId', 'Copy commit ID'),
    onClick: async (event) => {
      event.preventDefault()
      if (copying) {
        return
      }
      copying = true
      const copied = await copyClipboardText({
        text: head,
        failureMessage: translate('browser.grabToast.copyFailed', "Couldn't copy")
      })
      if (copied) {
        toast.dismiss(toastId)
      } else {
        copying = false
      }
    }
  }
}

export function warnIfWorktreeBranchRecovery(
  result: RemoveWorktreeResult,
  scope: BranchRecoveryScope
): void {
  warnIfBranchRecovery(result?.branchRecovery, scope)
  if (Array.isArray(result?.nestedBranchRecoveries)) {
    for (const child of result.nestedBranchRecoveries) {
      if (typeof child?.worktreeId === 'string') {
        warnIfBranchRecovery(child, { ...scope, worktreeId: child.worktreeId })
      }
    }
  }
}

export function warnIfBranchRecovery(
  recovery: RemoveWorktreeResult['branchRecovery'],
  scope: BranchRecoveryScope,
  failureDetails?: ReactNode
): boolean {
  if (
    !recovery ||
    typeof recovery.branchName !== 'string' ||
    typeof recovery.head !== 'string' ||
    !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(recovery.head)
  ) {
    return false
  }
  const { status, branchName, head } = recovery
  const branch = isolateBidi(branchName)
  const id = `worktree-branch-recovery:${preservedBranchCleanupScopeKey(scope)}:${branchName}:${head}:${status}`
  if (status === 'restored') {
    toast.warning(
      translate('workspaceDeletion.branchRestored', 'Git restored the tip of "{{branch}}"', {
        branch
      }),
      {
        id,
        description: createElement(
          Fragment,
          null,
          translate('workspaceDeletion.branchReflogWarning', 'Earlier reflog entries may be gone.'),
          ' ',
          failureDetails
        ),
        duration: Infinity
      }
    )
    return true
  }
  if (status !== 'missing' && status !== 'unconfirmed') {
    return false
  }
  toast.error(
    status === 'missing'
      ? translate('workspaceDeletion.branchMissing', 'Local branch "{{branch}}" is missing', {
          branch
        })
      : translate(
          'workspaceDeletion.branchRecoveryUnconfirmed',
          'Couldn’t confirm recovery of "{{branch}}"',
          { branch }
        ),
    {
      id,
      description: translate(
        'workspaceDeletion.keepLastCommit',
        'To keep its last known commit, create a new branch at {{head}}.',
        { head }
      ),
      duration: Infinity,
      action: copyCommitIdAction(id, head)
    }
  )
  return true
}
