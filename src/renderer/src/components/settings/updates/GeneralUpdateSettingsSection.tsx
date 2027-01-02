import type React from 'react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '../../../store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { GeneralRemoteServerUpdates } from './GeneralRemoteServerUpdates'
import { ServerAutomaticUpdatesSetting } from './ServerAutomaticUpdatesSetting'
import {
  LOCAL_SETTINGS_HOST_SCOPE,
  type SettingsHostScope
} from '@/runtime/hosts/selection/settings-host-scope'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { ReleaseChannelSection } from './ReleaseChannelSection'
import { UpdateDelaySetting } from './UpdateDelaySetting'
import { AutomaticUpdatesSetting } from './AutomaticUpdatesSetting'
import { AutoRestartAfterUpdateSetting } from './AutoRestartAfterUpdateSetting'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useNow } from '@/lib/window-activity/use-now'
import {
  getOrcaCloudTeamCapabilities,
  teamDisablesUpdatesFor
} from '../../../../../shared/orca-profiles/orca-cloud-team-policy'
import { resolveAutomaticUpdateMode } from '../../../../../shared/updater/automatic-update-mode'
import { getBuiltInAppIconUrl } from '../appearance/app-icon-urls'
import { UpdateStatusRow } from './UpdateStatusRow'
import { getUpdateStatusRowModel } from './update-status-row-model'
import { matchesSettingsSearch } from '../search/settings-search'
import { getGeneralUpdatesTitleSearchEntries } from '../general/general-search'
import { getCheckForUpdatesSearchEntry } from './updates-search'

export function GeneralUpdateSettingsSection({
  headerAction,
  hostScope = LOCAL_SETTINGS_HOST_SCOPE
}: { headerAction?: React.ReactNode; hostScope?: SettingsHostScope } = {}): React.JSX.Element {
  const t = useTranslate()
  const updateStatus = useAppStoreKey('updateStatus')
  // Why: searching the card's name (or its old About name) means the whole card, not rows that also match.
  const searchQuery = useAppStoreKey('settingsSearchQuery')
  // Orca web has only server rows, so any match shows them instead of a heading over nothing.
  const showAllRows =
    isWebClientLocation() ||
    matchesSettingsSearch(searchQuery, getGeneralUpdatesTitleSearchEntries())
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
  const installTarget = useAppStoreKey('retainedUpdateTarget')
  const appIcon = useAppStoreKey('settings', (settings) => settings?.appIcon)
  const automaticUpdateMode = useAppStoreKey('settings', (settings) =>
    resolveAutomaticUpdateMode(settings)
  )
  const teamPolicy = useAppStoreKey(
    'orcaProfileAuthStatus',
    (orcaProfileAuthStatus) => getOrcaCloudTeamCapabilities(orcaProfileAuthStatus)?.teamPolicy
  )
  const teamDelayDays = teamPolicy?.updateDelayDays
  const updatesDisabledByTeam = teamDisablesUpdatesFor(teamPolicy, appVersion)
  // The delay only matters when something will check: hidden when the team turns updates off, or
  // when the user turned checks off and the team neither sets a delay nor forces updates.
  const showUpdateDelay =
    !updatesDisabledByTeam &&
    (automaticUpdateMode !== 'off' ||
      teamDelayDays !== undefined ||
      teamPolicy?.forceUpdates === true)
  const showAutoRestartWhenIdle =
    !updatesDisabledByTeam && teamPolicy?.forceUpdates !== true && automaticUpdateMode === 'auto'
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
    appStoreActions.setUpdateStartedInSettings(true)
    const unmark = (): void => appStoreActions.setUpdateStartedInSettings(false)
    void window.api.updater
      .quitAndInstall()
      // A refused or failed request emits no status, so its mark must not claim a later run.
      .then((admission) => !admission.accepted && unmark())
      .catch((error: unknown) => {
        unmark()
        setFailedRestartTarget(installTarget)
        // Read the status now, not when the click happened: macOS may have staged it meanwhile.
        if (!useAppStore.getState().updateStatus.installOnQuit) {
          toast.error(
            t(
              'auto.components.UpdateCard.restartToInstallFailed',
              'Could not restart to install the update.'
            ),
            { description: readIpcErrorDetail(error) }
          )
        }
      })
  }

  const handleDownload = (): void => {
    appStoreActions.setUpdateStartedInSettings(true)
    void window.api.updater.download().catch((error) => {
      appStoreActions.setUpdateStartedInSettings(false)
      toast.error(
        t(
          'auto.components.settings.GeneralUpdateSettingsSection.02dc082e70',
          'Could not start the update download.'
        ),
        { description: readIpcErrorDetail(error) }
      )
    })
  }

  const model = getUpdateStatusRowModel(updateStatus, {
    showManualRestart,
    retainedVersion: nextRetainedVersion,
    canSkipDelay: teamDelayDays === undefined,
    updatesDisabledByTeam,
    now
  })

  return (
    <SettingsGroup
      key="updates"
      // Hidden, not unmounted: the rows load what decides whether they show.
      className={
        isWebClientLocation() ? 'has-[[data-settings-group-body]:empty]:hidden' : undefined
      }
      title={t('settings.general.about.title', 'Updates')}
      action={
        // The header sits 4px in; this lines a ghost action's text up with the rows' 20px right edge.
        headerAction ? <div className="pe-2">{headerAction}</div> : undefined
      }
      onHeaderClick={(event) => {
        // Only the title reveals channels; an Option-click on the header's Star must stay a star.
        const onAction = event.target instanceof Element && event.target.closest('button')
        if (event.altKey && !onAction && !isWebClientLocation()) {
          setChannelSwitcherRevealed((revealed) => !revealed)
        }
      }}
    >
      {isWebClientLocation() ? null : (
        <>
          <SearchableSetting
            title={t(
              'auto.components.settings.GeneralUpdateSettingsSection.6d27bd46e3',
              'Check for updates'
            )}
            description={t(
              'auto.components.settings.GeneralUpdateSettingsSection.ceb579abaf',
              'Check for app updates and install a newer Orca version.'
            )}
            keywords={getCheckForUpdatesSearchEntry().keywords}
            forceVisible={showAllRows}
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
          <AutomaticUpdatesSetting appVersion={appVersion} forceVisible={showAllRows} />
          {showAutoRestartWhenIdle ? (
            <AutoRestartAfterUpdateSetting forceVisible={showAllRows} />
          ) : null}
          {showUpdateDelay ? <UpdateDelaySetting forceVisible={showAllRows} /> : null}
        </>
      )}
      {channelSwitcherRevealed ? <ReleaseChannelSection /> : null}
      <ServerAutomaticUpdatesSetting
        // A save still on its way belongs to the server it was made for.
        key={getRuntimeTargetHostId(hostScope.target)}
        hostScope={hostScope}
        forceVisible={showAllRows}
      />
      <GeneralRemoteServerUpdates forceVisible={showAllRows} />
    </SettingsGroup>
  )
}
