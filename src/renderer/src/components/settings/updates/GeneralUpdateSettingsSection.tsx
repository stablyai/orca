import type React from 'react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '../../../store/index'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { getReleaseChannelLabel } from '@/app-shell/updates/updater-message-copy'
import { useTranslate } from '@/i18n/use-translate'
import { GeneralRemoteServerUpdates } from './GeneralRemoteServerUpdates'
import { ReleaseChannelSection } from './ReleaseChannelSection'
import { UpdateDelaySetting } from './UpdateDelaySetting'
import { AutomaticUpdatesSetting } from './AutomaticUpdatesSetting'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useNow } from '@/lib/window-activity/use-now'
import { getOrcaCloudTeamCapabilities } from '../../../../../shared/orca-profiles/orca-cloud-team-policy'
import { resolveAutomaticUpdateMode } from '../../../../../shared/updater/automatic-update-mode'
import { getBuiltInAppIconUrl } from '../appearance/app-icon-urls'
import { resolveEffectiveUpdatePolicyLocks } from './automatic-updates-setting-state'
import { UpdateStatusRow } from './UpdateStatusRow'
import { getUpdateStatusRowModel } from './update-status-row-model'

export function GeneralUpdateSettingsSection({
  headerAction
}: { headerAction?: React.ReactNode } = {}): React.JSX.Element {
  const t = useTranslate()
  const updateStatus = useAppStore((s) => s.updateStatus)
  // Older hosts omit error versions; retain the target for accurate failure copy. Derived state,
  // not a ref, so the render stays pure.
  const [retainedVersion, setRetainedVersion] = useState<string | null>(null)
  const nextRetainedVersion =
    'version' in updateStatus && updateStatus.version
      ? updateStatus.version
      : updateStatus.state === 'checking' ||
          updateStatus.state === 'idle' ||
          updateStatus.state === 'not-available'
        ? // Clear old targets on clean/new cycles so later check failures cannot look like stale download failures.
          null
        : retainedVersion
  if (nextRetainedVersion !== retainedVersion) {
    setRetainedVersion(nextRetainedVersion)
  }

  const [appVersion, setAppVersion] = useState<string | null>(null)
  const installTarget = useAppStore((s) => s.retainedUpdateTarget)
  const appIcon = useAppStore((s) => s.settings?.appIcon)
  const automaticUpdateMode = useAppStore((s) => resolveAutomaticUpdateMode(s.settings))
  const teamPolicy = useAppStore(
    (s) => getOrcaCloudTeamCapabilities(s.orcaProfileAuthStatus)?.teamPolicy
  )
  const machinePolicy = useAppStore((s) => s.orcaProfileAuthStatus?.managedUpdatePolicy)
  const policyLocks = resolveEffectiveUpdatePolicyLocks(teamPolicy, machinePolicy, appVersion)
  const updatesDisabledByPolicy = policyLocks.disabledBy !== null
  // The delay only matters when something will check: hidden when policy turns updates off, or
  // when the user turned checks off and policy neither sets a delay nor forces updates.
  const showUpdateDelay =
    !updatesDisabledByPolicy &&
    (automaticUpdateMode !== 'off' || policyLocks.delayLock !== null || policyLocks.teamForced)
  const [failedRestartTarget, setFailedRestartTarget] = useState<typeof installTarget>(null)
  const showManualRestart =
    updateStatus.installOnQuit === true &&
    (updateStatus.state === 'error' ||
      (updateStatus.state === 'downloaded' &&
        !updateStatus.installing &&
        installTarget !== null &&
        failedRestartTarget === installTarget))
  const now = useNow(
    60_000,
    updateStatus.state === 'not-available' && Boolean(updateStatus.delayedUpdate)
  )
  // Hide channel switching behind Option/Alt-click because it can downgrade to unvetted builds.
  const [channelSwitcherRevealed, setChannelSwitcherRevealed] = useState(false)

  useEffect(() => {
    let cancelled = false
    void window.api.updater.getVersion().then((version) => {
      if (!cancelled) {
        setAppVersion(version)
      }
    })
    return () => {
      cancelled = true
    }
  }, [])

  const handleRestartToUpdate = (): void => {
    void window.api.updater.quitAndInstall().catch((error: unknown) => {
      setFailedRestartTarget(installTarget)
      // Read the status now, not when the click happened: macOS may have staged it meanwhile.
      if (!useAppStore.getState().updateStatus.installOnQuit) {
        toast.error(
          t(
            'auto.components.UpdateCard.restartToInstallFailed',
            'Could not restart to install the update.'
          ),
          { description: error instanceof Error ? error.message : String(error) }
        )
      }
    })
  }

  const handleDownload = (): void => {
    void window.api.updater.download().catch((error) => {
      toast.error(
        t(
          'auto.components.settings.GeneralUpdateSettingsSection.02dc082e70',
          'Could not start the update download.'
        ),
        { description: String((error as Error)?.message ?? error) }
      )
    })
  }

  const model = getUpdateStatusRowModel(updateStatus, {
    showManualRestart,
    retainedVersion: nextRetainedVersion,
    canSkipDelay: policyLocks.delayLock === null,
    updatesDisabledByTeam: updatesDisabledByPolicy,
    now
  })

  return (
    <SettingsGroup
      key="updates"
      title={t('settings.general.about.title', 'Orca Updates')}
      action={
        // The header sits 4px in; this lines a ghost action's text up with the rows' 20px right edge.
        headerAction ? <div className="pe-2">{headerAction}</div> : undefined
      }
      onHeaderClick={(event) => {
        // Only the title reveals channels; an Option-click on the header's Star must stay a star.
        const onAction = event.target instanceof Element && event.target.closest('button')
        if (event.altKey && !onAction) {
          setChannelSwitcherRevealed((revealed) => !revealed)
        }
      }}
    >
      <SearchableSetting
        title={t(
          'auto.components.settings.GeneralUpdateSettingsSection.6d27bd46e3',
          'Check for updates'
        )}
        description={t(
          'auto.components.settings.GeneralUpdateSettingsSection.ceb579abaf',
          'Check for app updates and install a newer Orca version.'
        )}
        keywords={['about', 'update', 'version', 'release notes', 'download']}
      >
        <UpdateStatusRow
          model={model}
          status={updateStatus}
          appVersion={appVersion}
          iconUrl={getBuiltInAppIconUrl(appIcon)}
          onDownload={handleDownload}
          onRestart={handleRestartToUpdate}
        />
      </SearchableSetting>
      {isWebClientLocation() ? null : <AutomaticUpdatesSetting appVersion={appVersion} />}
      {showUpdateDelay ? <UpdateDelaySetting /> : null}
      {channelSwitcherRevealed ? (
        policyLocks.channelLock ? (
          <SettingsRow
            label={t('settings.about.channel.title', 'Channel')}
            control={
              <span className="text-sm text-muted-foreground">
                {policyLocks.channelLock.channel !== null
                  ? policyLocks.channelLock.source === 'organization'
                    ? t('settings.about.channel.organizationSet', 'Set by your organization')
                    : t('settings.about.channel.teamSet', 'Set by your team')
                  : policyLocks.channelLock.source === 'organization'
                    ? t(
                        'settings.about.channel.organizationManaged',
                        'Managed by your organization'
                      )
                    : t('settings.about.channel.teamManaged', 'Managed by your team')}
                {policyLocks.channelLock.channel !== null ? (
                  <>
                    {' · '}
                    {getReleaseChannelLabel(policyLocks.channelLock.channel, t)}
                  </>
                ) : null}
              </span>
            }
          />
        ) : (
          <ReleaseChannelSection />
        )
      ) : null}
      <GeneralRemoteServerUpdates />
    </SettingsGroup>
  )
}
