import { useCallback } from 'react'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { persistConfirmationSkipPreference } from '@/components/dismiss/confirmation/confirmation-skip-preference'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import type { GitPushTarget } from '../../../../../../shared/worktree/types'

export const FORCE_PUSH_CONFIRM_SETTINGS_SECTION_ID = 'general-skip-force-push-confirm'

/** Every desktop Force Push asks first; settles false when dismissed so callers stop before mutating. */
export function useConfirmForcePush(): (
  pushTarget: GitPushTarget | undefined,
  upstreamName: string | undefined
) => Promise<boolean> {
  const confirm = useConfirmationDialog()
  const t = useTranslate()
  return useCallback(
    (pushTarget, upstreamName) => {
      // Read at call time so an opt-out or reset in another surface applies immediately.
      if (useAppStore.getState().settings?.skipForcePushConfirm) {
        return Promise.resolve(true)
      }
      // Name where the push lands: a fork push target overrides the tracked upstream.
      const upstream = pushTarget
        ? `${pushTarget.remoteName}/${pushTarget.branchName}`
        : upstreamName
      const label = t('sourceControl.forcePushConfirm.title', 'Force Push')
      return confirm({
        title: label,
        description: upstream
          ? t(
              'sourceControl.forcePushConfirm.description',
              'This can overwrite other people’s commits on {{upstream}}.',
              { upstream }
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
    },
    [confirm, t]
  )
}
