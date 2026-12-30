import { Button } from '@/components/ui/button'
import { BROWSER_SSH_WORKSPACE_ROUTING_SETTINGS_TARGET_ID } from '@/components/settings/navigation/settings-navigation-types'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'

/** Browsing on this device instead of the SSH host, set for every host or only this one. */
export type SshBrowserRoutingPause = 'global' | 'host'

export function SshBrowserRoutingPausedNote({
  pausedBy,
  targetId,
  disabled,
  onOpenRoutingSettings
}: {
  pausedBy: SshBrowserRoutingPause
  targetId: string | null
  disabled: boolean
  onOpenRoutingSettings?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      role="note"
      className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground"
    >
      <span>
        {pausedBy === 'host'
          ? t(
              'auto.components.settings.SshTargetForm.allowRemoteCliControlPausedHost',
              'Paused while this host uses this device.'
            )
          : t(
              'auto.components.settings.SshTargetForm.allowRemoteCliControlPausedGlobal',
              'Paused by "This device" routing.'
            )}
      </span>
      <Button
        type="button"
        variant="link"
        size="inlineText"
        disabled={disabled}
        onClick={() => {
          if (pausedBy === 'host' && targetId != null) {
            const current =
              useAppStore.getState().settings?.browserSshWorkspaceRoutingDisabledTargetIds ?? []
            if (!current.includes(targetId)) {
              return
            }
            void appStoreActions.updateSettings({
              browserSshWorkspaceRoutingDisabledTargetIds: current.filter((id) => id !== targetId)
            })
            return
          }
          onOpenRoutingSettings?.()
          appStoreActions.openSettingsTarget({
            pane: 'browser',
            repoId: null,
            sectionId: BROWSER_SSH_WORKSPACE_ROUTING_SETTINGS_TARGET_ID
          })
          appStoreActions.openSettingsPage()
        }}
      >
        {pausedBy === 'host' && targetId != null
          ? t('settings.browser.sshWorkspaceRouting.useHost', 'Use SSH host')
          : t('browser.sshEgress.settingsLink', 'Routing settings')}
      </Button>
    </div>
  )
}
