import { Fragment, useEffect, useEffectEvent, useMemo, useState } from 'react'
import { Trans } from 'react-i18next'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  AzureDevOpsIntegrationCard,
  GiteaIntegrationCard
} from '@/components/integrations/source-control/token-source-control-integration-cards'
import { BitbucketIntegrationCard } from '@/components/integrations/source-control/bitbucket-integration-card'
import {
  GitHubIntegrationCard,
  GitLabIntegrationCard
} from '@/components/integrations/source-control/cli-source-control-integration-cards'
import {
  usePickedPreflightCardStatuses,
  type PreflightCardStatuses
} from '@/components/integrations/source-control/source-control-preflight-card-status'
import { JiraIntegrationCard } from '@/components/integrations/task-trackers/jira-integration-card'
import { LinearIntegrationCard } from '@/components/integrations/task-trackers/linear-integration-card'
import {
  isSameHost,
  NO_PICKED_HOST
} from '@/components/integrations/task-trackers/integration-card-connection'
import {
  usePickedHostJiraConnection,
  usePickedHostLinearConnection
} from '@/components/integrations/task-trackers/task-tracker-host-adapters'
import {
  IntegrationCardGroup,
  IntegrationCardPresentationProvider
} from '@/components/integrations/presentation/integration-card-presentation'
import {
  resolveSettingsHostScope,
  type SettingsHostScope
} from '@/runtime/hosts/selection/settings-host-scope'
import {
  SettingsHostScopePicker,
  shouldShowSettingsHostScopePicker
} from '@/components/settings/host-scope/SettingsHostScopePicker'
import { useIntegrationProviderStatusRefresh } from '@/runtime/hosts/observations/use-integration-provider-status-refresh'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { JiraConnectionStatus } from '#shared/jira/jira-types'
import { hasUsableJiraAccess } from '#shared/jira/jira-site-access'
import type { LinearConnectionStatus } from '#shared/linear/workspace-types'
import { hasUsableLinearAccess } from '#shared/linear/linear-usable-access'
import { IntegrationStep } from './connect-integration-step'
import {
  deriveIntegrationFlowState,
  useIntegrationConnectionStatus,
  type IntegrationConnectionStatus
} from './use-integration-connection-status'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'

type TrackerConnectionState = { connected: boolean; checking: boolean }

function statusForHostScope(
  defaultStatus: IntegrationConnectionStatus,
  pickedPreflight: PreflightCardStatuses | undefined,
  pickedIsDefault: boolean,
  pickedLinear: TrackerConnectionState & { status: LinearConnectionStatus },
  pickedJira: TrackerConnectionState & { status: JiraConnectionStatus }
): Pick<
  IntegrationConnectionStatus,
  | 'reviewConnected'
  | 'reviewProviderName'
  | 'codeHostTaskProviderName'
  | 'trackerProviderName'
  | 'taskSourceNames'
  | 'trackerChecking'
> {
  if (!pickedPreflight && pickedIsDefault) {
    return defaultStatus
  }
  const s = pickedPreflight?.statuses
  const ready =
    pickedPreflight !== undefined && !pickedPreflight.unavailable && s?.ghStatus !== 'checking'
  const gh = pickedPreflight
    ? ready && s?.ghStatus === 'connected'
    : defaultStatus.taskSourceNames.includes('GitHub')
  const glab = pickedPreflight
    ? ready && s?.glabStatus === 'connected'
    : defaultStatus.taskSourceNames.includes('GitLab')
  const reviewProviderName = pickedPreflight
    ? !ready || !s
      ? null
      : gh
        ? 'GitHub'
        : glab
          ? 'GitLab'
          : s.bitbucketStatus === 'connected'
            ? 'Bitbucket'
            : s.azureDevOpsStatus === 'configured'
              ? 'Azure DevOps'
              : s.giteaStatus === 'configured'
                ? 'Gitea'
                : null
    : defaultStatus.reviewProviderName
  const linearConnected = pickedIsDefault
    ? defaultStatus.taskSourceNames.includes('Linear')
    : !pickedLinear.checking && pickedLinear.connected && hasUsableLinearAccess(pickedLinear.status)
  const jiraConnected = pickedIsDefault
    ? defaultStatus.taskSourceNames.includes('Jira')
    : !pickedJira.checking && pickedJira.connected && hasUsableJiraAccess(pickedJira.status)
  const trackerProviderName = linearConnected ? 'Linear' : jiraConnected ? 'Jira' : null
  const trackerChecking = pickedIsDefault
    ? defaultStatus.trackerChecking
    : trackerProviderName === null && (pickedLinear.checking || pickedJira.checking)
  return {
    reviewConnected: pickedPreflight ? reviewProviderName !== null : defaultStatus.reviewConnected,
    reviewProviderName,
    codeHostTaskProviderName: gh ? 'GitHub' : glab ? 'GitLab' : null,
    trackerProviderName,
    taskSourceNames: [
      ...(linearConnected ? (['Linear'] as const) : []),
      ...(jiraConnected ? (['Jira'] as const) : []),
      ...(gh ? (['GitHub'] as const) : []),
      ...(glab ? (['GitLab'] as const) : [])
    ],
    trackerChecking
  }
}

function TaskSourceNameList(props: { names: readonly string[] }): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {props.names.map((name, index) => (
        <Fragment key={name}>
          {index > 0
            ? index === props.names.length - 1
              ? props.names.length > 2
                ? t('auto.components.feature.wall.ConnectIntegrationsList.list_end', ', and ')
                : t('auto.components.feature.wall.ConnectIntegrationsList.list_pair', ' and ')
              : t('auto.components.feature.wall.ConnectIntegrationsList.list_mid', ', ')
            : null}
          <span className="font-semibold text-foreground">{name}</span>
        </Fragment>
      ))}
    </>
  )
}

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }

// Recommend review before tasks without gating either; completion follows real provider status.
export function ConnectIntegrationsList({
  hostScope: providedHostScope,
  pickedPreflight: providedPreflight,
  defaultHost = LOCAL_TARGET
}: {
  /** Provided by Settings > Setup guide, which shows the default host and no Host menu. */
  hostScope?: SettingsHostScope
  /** The page's own reading of `hostScope`, shared with the step's tick. */
  pickedPreflight?: PreflightCardStatuses
  /** Seeds the Getting started Host menu when no page scope is passed. */
  defaultHost?: RuntimeClientTarget
} = {}): React.JSX.Element {
  const t = useTranslate()
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const runtimeEnvironmentCatalogHydrated = useAppStoreKey('runtimeEnvironmentCatalogHydrated')
  const [hostChoice, setHostChoice] = useState<RuntimeClientTarget | null>(null)
  const isWebClient = isWebClientLocation()
  const defaultRuntimeEnvironmentId =
    defaultHost.kind === 'environment' ? defaultHost.environmentId : null
  const savedEnvironmentIdsKey = runtimeEnvironments.map((environment) => environment.id).join('\n')
  const localHostScope = useMemo(
    () =>
      resolveSettingsHostScope({
        choice: isWebClient ? null : hostChoice,
        defaultEnvironmentId: defaultRuntimeEnvironmentId,
        savedEnvironmentIds: savedEnvironmentIdsKey ? savedEnvironmentIdsKey.split('\n') : [],
        catalogHydrated: runtimeEnvironmentCatalogHydrated
      }),
    [
      defaultRuntimeEnvironmentId,
      hostChoice,
      isWebClient,
      runtimeEnvironmentCatalogHydrated,
      savedEnvironmentIdsKey
    ]
  )
  const activeHostScope = providedHostScope ?? localHostScope
  const showHostPicker =
    providedHostScope === undefined &&
    !isWebClient &&
    shouldShowSettingsHostScopePicker(activeHostScope, runtimeEnvironments)
  const cardHostScope = isWebClient ? undefined : activeHostScope
  const usesStorePreflight = useIntegrationProviderStatusRefresh(activeHostScope, cardHostScope)
  const ownPreflight = usePickedPreflightCardStatuses(
    usesStorePreflight || providedPreflight ? undefined : cardHostScope
  )
  const pickedPreflight = providedPreflight ?? ownPreflight
  const reaskSignedOut = useEffectEvent(() => {
    const statuses = providedPreflight?.statuses
    if (
      providedPreflight?.unavailable ||
      (statuses && statuses.ghStatus !== 'connected' && statuses.glabStatus !== 'connected')
    ) {
      providedPreflight?.refresh()
    }
  })
  // The page outlives this step, so reopening it has to notice a sign-in made elsewhere.
  useEffect(() => reaskSignedOut(), [])
  const reviewCardProps = { hostScope: cardHostScope, pickedPreflight }
  const defaultStatus = useIntegrationConnectionStatus()
  const pickedIsDefault =
    isWebClient || (activeHostScope.available && isSameHost(activeHostScope.target, defaultHost))
  const pickedLinear = usePickedHostLinearConnection(
    pickedIsDefault ? NO_PICKED_HOST : activeHostScope
  )
  const pickedJira = usePickedHostJiraConnection(pickedIsDefault ? NO_PICKED_HOST : activeHostScope)
  const status = statusForHostScope(
    defaultStatus,
    pickedPreflight,
    pickedIsDefault,
    pickedLinear,
    pickedJira
  )
  const [reviewReopened, setReviewReopened] = useState(false)

  const flow = deriveIntegrationFlowState({
    reviewConnected: status.reviewConnected,
    trackerProviderName: status.trackerProviderName,
    codeHostTaskProviderName: status.codeHostTaskProviderName,
    trackerChecking: status.trackerChecking
  })
  const reviewDone = status.reviewConnected
  const trackerDone = status.trackerProviderName !== null
  const reviewExpanded = !reviewDone || reviewReopened
  const reviewCanToggle = reviewDone
  // Reset manual expansion when connection facts change so stale choices cannot override the new defaults.
  const [taskToggle, setTaskToggle] = useState<{
    expanded: boolean
    whenTrackerDone: boolean
    whenReviewDone: boolean
  } | null>(null)
  const taskToggleCurrent =
    taskToggle !== null &&
    taskToggle.whenTrackerDone === trackerDone &&
    taskToggle.whenReviewDone === reviewDone
  // Keep dedicated trackers discoverable until one connects, even when code-host issues already satisfy tasks.
  const taskExpanded = taskToggleCurrent ? taskToggle.expanded : reviewDone && !trackerDone

  return (
    <IntegrationCardPresentationProvider value="setup-guide">
      <div className="space-y-2.5">
        {showHostPicker ? (
          <div className="flex justify-end">
            <SettingsHostScopePicker
              scope={activeHostScope}
              environments={runtimeEnvironments}
              onChoose={setHostChoice}
            />
          </div>
        ) : null}
        <IntegrationStep
          index={0}
          state={flow.review}
          expanded={reviewExpanded}
          title={t(
            'auto.components.feature.wall.ConnectIntegrationsList.review_step_title',
            'See PR status while agents work'
          )}
          description={t(
            'auto.components.feature.wall.ConnectIntegrationsList.review_step_description',
            'Connect a review provider so Orca can show PR or MR status, checks, and reviews.'
          )}
          summary={
            <Trans
              i18n={i18n}
              defaults={t(
                'auto.components.feature.wall.ConnectIntegrationsList.reviewConnectedSummary',
                '<provider>{{provider}}</provider> connected for review status',
                { provider: status.reviewProviderName }
              )}
              components={{ provider: <span className="font-semibold text-foreground" /> }}
            />
          }
          onToggle={() => setReviewReopened((value) => !value)}
          canToggle={reviewCanToggle}
        >
          <IntegrationCardGroup>
            <GitHubIntegrationCard {...reviewCardProps} />
            <GitLabIntegrationCard {...reviewCardProps} />
            <BitbucketIntegrationCard {...reviewCardProps} />
            <AzureDevOpsIntegrationCard {...reviewCardProps} />
            <GiteaIntegrationCard {...reviewCardProps} />
          </IntegrationCardGroup>
        </IntegrationStep>

        <IntegrationStep
          index={1}
          state={flow.task}
          expanded={taskExpanded}
          title={t(
            'auto.components.feature.wall.ConnectIntegrationsList.task_step_title',
            'Start agents on your tasks without leaving Orca'
          )}
          description={t(
            'auto.components.feature.wall.ConnectIntegrationsList.33b650af52',
            'Connect where your team tracks work. Orca starts workspaces with the issue title, link, and context already attached.'
          )}
          summary={
            status.trackerProviderName ? (
              <Trans
                i18n={i18n}
                defaults={t(
                  'auto.components.feature.wall.ConnectIntegrationsList.tasksConnectedSummary',
                  '<sources/> connected for tasks'
                )}
                components={{ sources: <TaskSourceNameList names={status.taskSourceNames} /> }}
              />
            ) : (
              <Trans
                i18n={i18n}
                defaults={t(
                  'auto.components.feature.wall.ConnectIntegrationsList.codeHostTasksSummary',
                  '<provider>{{provider}}</provider> issues available as tasks · add Linear or Jira if your team plans work there',
                  { provider: status.codeHostTaskProviderName }
                )}
                components={{ provider: <span className="font-semibold text-foreground" /> }}
              />
            )
          }
          onToggle={() =>
            setTaskToggle({
              expanded: !taskExpanded,
              whenTrackerDone: trackerDone,
              whenReviewDone: reviewDone
            })
          }
        >
          <IntegrationCardGroup>
            <LinearIntegrationCard
              hostScope={cardHostScope}
              pickedConnection={pickedIsDefault ? undefined : pickedLinear}
            />
            <JiraIntegrationCard
              hostScope={cardHostScope}
              pickedConnection={pickedIsDefault ? undefined : pickedJira}
            />
          </IntegrationCardGroup>
          <p className="px-1 pt-0.5 text-[12px] leading-snug text-muted-foreground">
            {t(
              'auto.components.feature.wall.ConnectIntegrationsList.code_host_tasks_caption',
              "Your code host's issues also work as tasks."
            )}
          </p>
          <IntegrationCardGroup>
            <GitHubIntegrationCard {...reviewCardProps} />
            <GitLabIntegrationCard {...reviewCardProps} />
          </IntegrationCardGroup>
        </IntegrationStep>
      </div>
    </IntegrationCardPresentationProvider>
  )
}
