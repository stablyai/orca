import { useCallback } from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { persistConfirmationSkipPreference } from '@/components/dismiss/confirmation/confirmation-skip-preference'
import { useTranslate } from '@/i18n/use-translate'
import { resolveRemoteOperationErrorMessage } from '@/lib/source-control/remote/source-control-remote-error'
import { getRuntimeGitStatus } from '@/runtime/source-control/git/runtime-git-status-client'
import type { RuntimeGitContext } from '@/runtime/source-control/git/runtime-git-client-context'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { tryResolveGitOperationTarget } from '@/store/slices/editor/git/git-operation-target'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { GitPushTarget } from '../../../../../../shared/worktree/types'

export const FORCE_PUSH_CONFIRM_SETTINGS_SECTION_ID = 'general-skip-force-push-confirm'

export type ForcePushConfirmRequest = {
  worktreeId: string
  worktreePath: string
  connectionId?: string
  runtimeTarget?: RuntimeClientTarget | null
  pushTarget?: GitPushTarget
  /** The branch the user saw when asking; read from Git when the caller does not know it. */
  branch?: string | null
}

const shortBranch = (branch: string | null | undefined): string | null =>
  branch ? branch.replace(/^refs\/heads\//, '') : null

/** The current branch (HEAD commit when detached), or undefined when the read failed: reported like a failed push so it stays blocked. */
async function readForcePushBranch(context: RuntimeGitContext): Promise<string | null | undefined> {
  try {
    const status = await getRuntimeGitStatus(context, {
      admissionTier: 'interactive',
      includeLineStats: false
    })
    // A failed git status resolves with readError rather than rejecting.
    if (status.readError !== undefined) {
      throw new Error(status.readError)
    }
    return shortBranch(status.branch) ?? (status.head ? `HEAD@${status.head}` : null)
  } catch (error) {
    toast.error(resolveRemoteOperationErrorMessage(error, { isForcePush: true }))
    return undefined
  }
}

/** Every desktop Force Push asks first; settles false when dismissed or the branch changed while asking. */
export function useConfirmForcePush(): (request: ForcePushConfirmRequest) => Promise<boolean> {
  const confirm = useConfirmationDialog()
  const t = useTranslate()
  return useCallback(
    async ({ worktreeId, worktreePath, connectionId, runtimeTarget, pushTarget, branch }) => {
      // Read at call time so an opt-out or reset in another surface applies immediately.
      if (useAppStore.getState().settings?.skipForcePushConfirm) {
        return true
      }
      const target = tryResolveGitOperationTarget(useAppStore.getState(), worktreeId, {
        runtimeTarget: runtimeTarget ?? undefined
      })
      const readBranch = (): Promise<string | null | undefined> =>
        target
          ? readForcePushBranch({ target, worktreeId, worktreePath, connectionId })
          : Promise.resolve(null)
      const branchAtOpen = shortBranch(branch) ?? (await readBranch())
      if (branchAtOpen === undefined) {
        return false
      }
      const label = t('sourceControl.forcePushConfirm.title', 'Force Push')
      const confirmed = await confirm({
        title: label,
        // Only an explicit push target is certainly where the push lands; a configured pushRemote can differ from upstream.
        description: pushTarget
          ? t(
              'sourceControl.forcePushConfirm.description',
              'This can overwrite other people’s commits on {{upstream}}.',
              { upstream: `${pushTarget.remoteName}/${pushTarget.branchName}` }
            )
          : t(
              'sourceControl.forcePushConfirm.descriptionRemote',
              'This can overwrite other people’s commits on the remote.'
            ),
        confirmLabel: label,
        confirmVariant: 'destructive',
        dontAskAgain: {
          onConfirmed: () =>
            persistConfirmationSkipPreference({
              updates: { skipForcePushConfirm: true },
              settingsSectionId: FORCE_PUSH_CONFIRM_SETTINGS_SECTION_ID,
              updateSettings: appStoreActions.updateSettings,
              openSettingsPage: appStoreActions.openSettingsPage,
              openSettingsTarget: appStoreActions.openSettingsTarget
            })
        }
      })
      // An unresolved host is refused out loud by the push itself.
      if (!confirmed || !target) {
        return confirmed
      }
      // The dialog widens the click-to-push window; a branch switched meanwhile must not be pushed.
      const branchNow = await readBranch()
      return branchNow !== undefined && branchNow !== null && branchNow === branchAtOpen
    },
    [confirm, t]
  )
}
