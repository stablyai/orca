import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { ArrowRight, BookOpen } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useOrcaProfileAuthStatusRefresh } from '@/components/orca-profiles/use-orca-profile-auth-status-refresh'
import { useTranslate } from '@/i18n/use-translate'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { OrcaSignInButton, OrcaSignInWaitNotice } from '../../../orca-profiles/OrcaSignInProgress'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting
} from '../../host-scope/use-host-setting'
import { useLocalHostRename } from '@/runtime/hosts/display/saved-host-name'
import { usePickedSettingsHostName } from '../../host-scope/setting-scope-label'
import { getLocalExecutionHostLabel } from '../../../../../../shared/execution-host/execution-host'
import { appStoreActions } from '@/store/actions'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../../../../shared/orca-profiles/orca-cloud-team-policy'

type HowToStep = { key: string; title: string; description: string }

export function ShareSkillsSettingsPane({
  hostScope
}: {
  hostScope: SettingsHostScope
}): React.JSX.Element {
  const t = useTranslate()
  const openSkillsPage = appStoreActions.openSkillsPage
  const openSkillsSharedLinks = appStoreActions.openSkillsSharedLinks
  const settings = useAppStoreKey('settings')
  const updateSettings = appStoreActions.updateSettings
  const authStatus = useAppStoreKey('orcaProfileAuthStatus')
  const signedIn = authStatus?.state === 'connected'
  const isWebClient = isWebClientLocation()
  const pickedHostName = usePickedSettingsHostName()
  const localRename = useLocalHostRename()
  const hostLabel = pickedHostName ?? localRename ?? getLocalExecutionHostLabel()
  // The host that runs an agent or the CLI checks its own switch, so the row edits that host's.
  const {
    setting: agentSharing,
    readOnly: agentSharingReadOnly,
    update: updateAgentSharing
  } = useHostSetting({
    owner: hostScope.target,
    available: hostScope.available,
    settingKey: 'agentSkillSharingEnabled',
    localSettings: settings ?? {},
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })
  const localTeamBlocked = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.skillSharing)
  // A remote host publishes under its own account and applies that team's rules itself.
  const teamBlocked = localTeamBlocked && !runtimeTargetEnvironmentId(hostScope.target)
  const agentSharingEnabled = !teamBlocked && agentSharing.state === 'ready' && agentSharing.value
  const canChangeAgentSharing =
    !teamBlocked &&
    !isWebClient &&
    hostScope.available &&
    agentSharing.state === 'ready' &&
    !agentSharingReadOnly

  function agentSharingDescription(): string {
    if (teamBlocked) {
      return t('settings.shareSkills.teamDisabled', 'Skill sharing is turned off by your team.')
    }
    if (isWebClient) {
      return t(
        'auto.components.settings.shareSkills.allowAgentPublishingWebDescription',
        'Desktop only. Open Settings → Share Skills on the host device to change this setting.'
      )
    }
    if (!hostScope.available || agentSharing.state === 'error') {
      return t(
        'settings.shareSkills.hostReadFailed',
        'Couldn’t load skill publishing settings from {{host}}.',
        { host: hostLabel }
      )
    }
    if (agentSharing.state === 'unsupported') {
      return t(
        'settings.shareSkills.hostUnsupported',
        '{{host}} needs a newer Orca to share skills. Update Orca on {{host}}.',
        {
          host: hostLabel
        }
      )
    }
    if (agentSharingReadOnly) {
      return getHostSettingUnsupportedNote(hostLabel, t)
    }
    return t(
      'auto.components.settings.shareSkills.allowAgentPublishingDescription',
      'Let commands publish named skills. Off by default because folders may contain scripts, settings or secrets.'
    )
  }

  useOrcaProfileAuthStatusRefresh()

  const steps: HowToStep[] = [
    {
      key: 'select',
      title: t('auto.components.settings.shareSkills.selectTitle', 'Select one or more skills'),
      description: t(
        'auto.components.settings.shareSkills.selectDescription',
        'Open Skills, choose Share skills, and select the skills to bundle behind one link.'
      )
    },
    {
      key: 'review',
      title: t('auto.components.settings.shareSkills.reviewTitle', 'Review and publish'),
      description: t(
        'auto.components.settings.shareSkills.reviewDescription',
        'Review included files, scripts, and executables before uploading the immutable bundle.'
      )
    },
    {
      key: 'share',
      title: t('auto.components.settings.shareSkills.copyTitle', 'Copy the unlisted link'),
      description: t(
        'auto.components.settings.shareSkills.copyDescription',
        'Anyone with the link can inspect and install all or selected skills without signing in.'
      )
    },
    {
      key: 'manage',
      title: t('auto.components.settings.shareSkills.manageTitle', 'Manage or revoke links'),
      description: t(
        'auto.components.settings.shareSkills.manageDescription',
        'Revoking blocks future access. Skills already installed on another machine remain there.'
      )
    }
  ]

  return (
    <div className="space-y-10">
      <SettingsGroup
        title={t('auto.components.settings.shareSkills.linkTitle', 'Unlisted skill links')}
        description={t(
          'auto.components.settings.shareSkills.linkDescription',
          'Bundles are unlisted. Anyone with the link has access, so share it only with people you trust.'
        )}
      >
        <SettingsSwitchRow
          label={t(
            'auto.components.settings.shareSkills.allowAgentPublishing',
            'Allow agents and the Orca CLI to publish skill links'
          )}
          description={agentSharingDescription()}
          checked={agentSharingEnabled}
          disabled={!canChangeAgentSharing}
          onChange={() => {
            if (canChangeAgentSharing) {
              void updateAgentSharing(!agentSharingEnabled)
            }
          }}
        />

        {!isWebClient ? (
          <SettingsSwitchRow
            label={t('auto.components.settings.shareSkills.showButton', 'Show Skills button')}
            description={t(
              'auto.components.settings.shareSkills.showButtonDescription',
              'Show the Skills shortcut in the sidebar.'
            )}
            setting="showSkillsButton"
            checked={settings?.showSkillsButton === true}
            onChange={() => void updateSettings({ showSkillsButton: !settings?.showSkillsButton })}
          />
        ) : null}

        {!signedIn ? (
          <section data-settings-row="" className="flex flex-wrap items-center gap-4 py-3">
            <div className="min-w-0 grow basis-48 space-y-1">
              <h3 className="text-sm font-medium">
                {t('auto.components.settings.shareSkills.signInTitle', 'Sign in to share skills')}
              </h3>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {isWebClient
                  ? t(
                      'auto.components.settings.shareSkills.signInWebDescription',
                      'Publishing and link management are available in the Orca desktop app.'
                    )
                  : t(
                      'auto.components.settings.shareSkills.signInDescription',
                      'Use your Orca account to publish bundles and manage their links. Recipients do not need an account.'
                    )}
              </p>
            </div>
            {!isWebClient ? (
              <OrcaSignInButton size="sm" disabled={authStatus?.configured !== true}>
                {authStatus?.state === 'reconnect-required'
                  ? t('auto.components.settings.shareSkills.signInAgain', 'Sign in again')
                  : t('auto.components.settings.shareSkills.signIn', 'Sign in to Orca')}
              </OrcaSignInButton>
            ) : null}
            {!isWebClient ? <OrcaSignInWaitNotice className="basis-full" /> : null}
          </section>
        ) : null}

        {/* Keep unbounded link inventory on its publishing page; Settings retains the preference and navigation. */}
        {signedIn && !isWebClient ? (
          <section data-settings-row="" className="flex flex-wrap items-center gap-4 py-3">
            <div className="min-w-0 flex-1 space-y-1">
              <h3 className="text-sm font-medium">
                {t('auto.components.settings.shareSkills.activeLinks', 'Active shared links')}
              </h3>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t(
                  'auto.components.settings.shareSkills.activeLinksDescription',
                  'Only people with a link can open it. Unshare a link to block future inspection and installs.'
                )}
              </p>
            </div>
            <Button type="button" variant="outline" size="sm" onClick={openSkillsSharedLinks}>
              {t('auto.components.settings.shareSkills.57e360b791', 'Manage in skills')}
              <ArrowRight className="size-3.5" />
            </Button>
          </section>
        ) : null}
      </SettingsGroup>

      <SettingsGroup
        title={t('auto.components.settings.shareSkills.howToTitle', 'How to share skills')}
        description={t(
          'auto.components.settings.shareSkills.howToDescription',
          'Publish one skill or a bundle such as a collection of 30 skills behind one link.'
        )}
        bodyClassName="py-4"
      >
        <div className="space-y-4">
          <ol className="space-y-3">
            {steps.map((step, index) => (
              <li key={step.key} className="flex items-start gap-3">
                <span className="flex size-6 shrink-0 items-center justify-center rounded-full border border-border/60 bg-muted/30 text-[11px] font-semibold text-muted-foreground">
                  {index + 1}
                </span>
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="text-sm font-medium">{step.title}</p>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {step.description}
                  </p>
                </div>
              </li>
            ))}
          </ol>

          {!isWebClient ? (
            <Button
              type="button"
              variant="ghost"
              className="h-auto w-full justify-start whitespace-normal rounded-md border border-border/60 bg-muted/20 px-4 py-3 text-left hover:bg-muted/35 hover:text-foreground"
              onClick={openSkillsPage}
            >
              <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-background text-muted-foreground">
                <BookOpen className="size-4" />
              </span>
              <span className="min-w-0 flex-1 space-y-0.5">
                <span className="block text-sm font-medium text-foreground">
                  {t('auto.components.settings.shareSkills.c07ba8ab0b', 'Open skills')}
                </span>
                <span className="block text-xs font-normal text-muted-foreground">
                  {t(
                    'auto.components.settings.shareSkills.openSkillsDescription',
                    'Publish a bundle, install from a link, or manage installed and shared skills.'
                  )}
                </span>
              </span>
              <ArrowRight className="ml-auto size-4 shrink-0 text-muted-foreground" />
            </Button>
          ) : null}
        </div>
      </SettingsGroup>
    </div>
  )
}
