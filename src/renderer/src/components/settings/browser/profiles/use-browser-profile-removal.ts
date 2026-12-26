import { useRef } from 'react'
import { toast } from 'sonner'
import type { BrowserSessionProfile } from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { useTranslate } from '@/i18n/use-translate'
import { translateBrowserSessionProfileLabel } from '@/lib/browser/profiles/browser-session-profile-label'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { useAppStore } from '@/store/index'
import type { ProfileCookieClearHost } from './use-profile-cookie-clear'

/** Removes a browser profile from the host it is listed for once the person confirms what goes with it. */
export function useBrowserProfileRemoval(
  profile: BrowserSessionProfile,
  host: ProfileCookieClearHost
): () => Promise<void> {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const running = useRef(false)

  const confirmAndRemove = async (): Promise<void> => {
    const label = translateBrowserSessionProfileLabel(profile.label, profile.id, t)
    const parsedHost = parseExecutionHostId(host.id)
    const environmentId = parsedHost?.kind === 'runtime' ? parsedHost.environmentId : null
    const pairingRevision = environmentId && getRuntimeEnvironmentRevision(environmentId)
    const accepted = await confirm({
      title: environmentId
        ? t('browser.profileRemoval.confirmTitle', 'Remove profile "{{profile}}" from {{host}}?', {
            profile: label,
            host: host.label
          })
        : t(
            'browser.profileRemoval.confirmTitleLocal',
            'Remove profile "{{profile}}" from this computer?',
            { profile: label }
          ),
      description: t(
        'browser.profileRemoval.confirmDescription',
        "This signs you out of every site in this profile and deletes its saved passwords, site permissions and cache. Open tabs that use it stop working. This can't be undone."
      ),
      confirmLabel: t('browser.profileRemoval.remove', 'Remove'),
      confirmVariant: 'destructive'
    })
    if (!accepted) {
      return
    }
    // Re-paired while the dialog was open: the confirmed server is gone, so nothing is removed.
    const samePairing =
      (environmentId && getRuntimeEnvironmentRevision(environmentId)) === pairingRevision
    if (
      samePairing &&
      (await useAppStore.getState().deleteBrowserSessionProfile(profile.id, host.id))
    ) {
      toast.success(
        t(
          'auto.components.settings.BrowserProfileRow.8e636cae25',
          'Profile "{{value0}}" removed.',
          { value0: label }
        )
      )
    } else {
      toast.error(
        t(
          'auto.components.settings.BrowserProfileRow.removeFailed',
          'Could not remove profile "{{value0}}".',
          { value0: label }
        )
      )
    }
  }

  return async () => {
    if (running.current) {
      return
    }
    running.current = true
    await confirmAndRemove().finally(() => {
      running.current = false
    })
  }
}
