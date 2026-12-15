import { ArrowRight, Files } from 'lucide-react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { Button } from '@/components/ui/button'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { useTopoProfileAuthStatusRefresh } from '@/components/topo-profiles/use-topo-profile-auth-status-refresh'
import { useAppStore } from '@/store/index'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useTranslate } from '@/i18n/use-translate'
import { TopoSignInButton, TopoSignInWaitNotice } from '../../topo-profiles/TopoSignInProgress'
import { useTopoTeamFeatureBlocked } from '@/lib/topo-team-policy'
import { TOPO_CLOUD_TEAM_POLICY_FLAGS } from '../../../../../shared/topo-profiles/topo-cloud-team-policy'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useServerSettingValue,
  useSettingsHostLabel,
  type HostSettingsReply
} from '../host-scope/use-host-setting'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { appStoreActions } from '@/store/actions'

type HowToStep = { key: string; title: string; description: string }

function readArtifactSharing(
  settings: HostSettingsReply & { artifactSharingBlockedByTeam?: boolean }
): { enabled: boolean; blockedByTeam?: boolean } | undefined {
  if (typeof settings.artifactSharingEnabled !== 'boolean') {
    return undefined
  }
  return {
    enabled: settings.artifactSharingEnabled,
    blockedByTeam: settings.artifactSharingBlockedByTeam
  }
}

export function ArtifactsSettingsPane({
  hostScope,
  settings,
  updateSettings
}: {
  hostScope: SettingsHostScope
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
<<<<<<< HEAD
  const openArtifactsPage = useAppStore((state) => state.openArtifactsPage)
  const authStatus = useAppStore((state) => state.topoProfileAuthStatus)
=======
  const openArtifactsPage = appStoreActions.openArtifactsPage
  const authStatus = useAppStore((state) => state.orcaProfileAuthStatus)
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
  const signedIn = authStatus?.state === 'connected'
  const isWebClient = isWebClientLocation()
  const localTeamBlocked = useTopoTeamFeatureBlocked(TOPO_CLOUD_TEAM_POLICY_FLAGS.artifactSharing)
  const environmentId = runtimeTargetEnvironmentId(hostScope.target)
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const { setting, update } = useServerSettingValue({
    environmentId: hostScope.available ? environmentId : null,
    read: readArtifactSharing,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })
  const sharing = environmentId
    ? setting.state === 'ready'
      ? setting.value
      : undefined
    : { enabled: settings.artifactSharingEnabled === true, blockedByTeam: localTeamBlocked }
  const teamBlocked = sharing?.blockedByTeam === true
  const sharingEnabled = !teamBlocked && sharing?.enabled === true
  const canChangeSharing = !isWebClient && hostScope.available && sharing?.blockedByTeam === false
  const showEnableInstructions = !sharingEnabled && (canChangeSharing || isWebClient)

  useTopoProfileAuthStatusRefresh()

  function publishingDescription(): string {
    if (teamBlocked) {
      return t('settings.artifacts.teamDisabled', 'Artifact sharing is turned off by your team.')
    }
    if (isWebClient) {
      return t(
        'auto.components.settings.artifacts.allowPublishingWebDescription',
        'Desktop only. Open Settings → Artifacts on the host device to change this setting.'
      )
    }
    if (!hostScope.available || setting.state === 'error') {
      return t(
        'settings.artifacts.hostReadFailed',
        'Couldn’t load artifact publishing settings from {{host}}.',
        { host: hostLabel }
      )
    }
    if (setting.state === 'unsupported') {
      return t(
        'settings.artifacts.hostUnsupported',
        'Artifact publishing is unavailable on {{host}}.',
        { host: hostLabel }
      )
    }
    if (environmentId && sharing && sharing.blockedByTeam === undefined) {
      return getHostSettingUnsupportedNote(hostLabel, t)
    }
    return t(
      'auto.components.settings.artifacts.allowPublishingDescription',
      'Publish HTML and Markdown files as links anyone with the URL can open. Existing links remain until you delete them from Artifacts.'
    )
  }

  const howToSteps: HowToStep[] = [
    ...(!showEnableInstructions
      ? []
      : [
          {
            key: 'enable',
            title: t(
              'auto.components.settings.artifacts.enableStepTitle',
              'Enable artifact sharing'
            ),
            description: isWebClient
              ? t(
                  'auto.components.settings.artifacts.enableStepWebDescription',
                  'Open Settings → Artifacts in the Topo desktop app on the host device and enable publishing.'
                )
              : t(
                  'auto.components.settings.artifacts.enableStepDescription',
                  'Turn on “Allow publishing public artifact links” above.'
                )
          }
        ]),
    {
      key: 'share',
      title: t('auto.components.settings.artifacts.shareStepTitle', 'Choose a file to share'),
      description: t(
        'auto.components.settings.artifacts.shareStepDescription',
        'Open an HTML or Markdown file and select Share as artifact, or ask an agent to share it.'
      )
    },
    {
      key: 'link',
      title: t('auto.components.settings.artifacts.linkStepTitle', 'Copy the public link'),
      description: t(
        'auto.components.settings.artifacts.linkStepDescription',
        'After publishing, copy the link and send it to your team.'
      )
    },
    {
      key: 'manage',
      title: t('auto.components.settings.artifacts.manageStepTitle', 'Manage it in Topo'),
      description: t(
        'auto.components.settings.artifacts.manageStepDescription',
        'Open Artifacts from the sidebar to preview or remove links.'
      )
    }
  ]

  return (
    <div className="space-y-8">
      <SettingsGroup>
        <SettingsSwitchRow
          label={t(
            'auto.components.settings.artifacts.allowPublishing',
            'Allow publishing public artifact links'
          )}
          description={publishingDescription()}
          checked={sharingEnabled}
          disabled={!canChangeSharing}
          onChange={() => {
            if (canChangeSharing) {
              const enabled = !sharingEnabled
              const patch = { artifactSharingEnabled: enabled }
              void (environmentId
                ? update(patch, { enabled, blockedByTeam: false })
                : updateSettings(patch))
            }
          }}
        />
        <SettingsSwitchRow
          label={t('auto.components.settings.artifacts.09f41ce46c', 'Show artifacts button')}
          description={t(
            'auto.components.settings.artifacts.showButtonDescription',
            'Show the Artifacts shortcut in the sidebar.'
          )}
          setting="showArtifactsButton"
          checked={settings.showArtifactsButton === true}
          onChange={() =>
            void updateSettings({ showArtifactsButton: !settings.showArtifactsButton })
          }
        />
        {!signedIn && !localTeamBlocked ? (
          <section data-settings-row="" className="flex flex-wrap items-center gap-4 py-3">
            <div className="min-w-0 flex-1 space-y-1">
              <h3 className="text-sm font-medium">
                {t('auto.components.settings.artifacts.signInTitle', 'Sign in to share artifacts')}
              </h3>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t(
                  'auto.components.settings.artifacts.signInDescription',
                  'Use your Topo account to upload artifacts and manage their public links.'
                )}
              </p>
            </div>
            <TopoSignInButton size="sm" disabled={authStatus?.configured !== true}>
              {authStatus?.state === 'reconnect-required'
                ? t('auto.components.settings.artifacts.signInAgain', 'Sign in again')
                : t('auto.components.settings.artifacts.signIn', 'Sign in to Topo')}
            </TopoSignInButton>
            <TopoSignInWaitNotice className="basis-full" />
          </section>
        ) : null}
      </SettingsGroup>
      <SettingsGroup
        title={t('auto.components.settings.artifacts.howToTitle', 'How to use Artifacts')}
        description={
          teamBlocked || (!sharingEnabled && !showEnableInstructions)
            ? undefined
            : sharingEnabled
              ? t(
                  'auto.components.settings.artifacts.howToDescription',
                  'Publish HTML or Markdown files as public links, then share them with your team.'
                )
              : t(
                  'auto.components.settings.artifacts.howToDescriptionDisabled',
                  'Enable artifact sharing above to publish HTML or Markdown files as public links.'
                )
        }
        bodyClassName="py-4"
      >
        <div className="space-y-4">
          {!teamBlocked && (
            <ol className="space-y-3">
              {howToSteps.map((step, index) => (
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
          )}

          <Button
            type="button"
            variant="ghost"
            className="h-auto w-full justify-start whitespace-normal rounded-md border border-border/60 bg-muted/20 px-4 py-3 text-left hover:bg-muted/35 hover:text-foreground"
            onClick={openArtifactsPage}
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-background text-muted-foreground">
              <Files className="size-4" />
            </span>
            <span className="min-w-0 flex-1 space-y-0.5">
              <span className="block text-sm font-medium text-foreground">
                {t('auto.components.settings.artifacts.7b2b114099', 'Open artifacts')}
              </span>
              <span className="block text-xs font-normal text-muted-foreground">
                {t(
                  'auto.components.settings.artifacts.openArtifactsDescriptionV2',
                  'Preview, copy, and manage links shared through your account.'
                )}
              </span>
            </span>
            <ArrowRight className="ml-auto size-4 shrink-0 text-muted-foreground" />
          </Button>
        </div>
      </SettingsGroup>
    </div>
  )
}
