import React, { Suspense, useEffect, useState } from 'react'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import type { Translate } from '@/i18n/use-translate'
import { getSettingsPageDefinition } from '../navigation/settings-pages'
import { PROJECT_SETTINGS_SECTION_ID } from '../navigation/settings-navigation-types'
import { isBotsSettingsSection } from '../bots/bot-settings-section-ids'
import {
  PickedIntegrationConnectionsContext,
  usePickedHostJiraConnection,
  usePickedHostLinearConnection
} from '../../integrations/task-trackers/task-tracker-host-adapters'
import { NO_PICKED_HOST } from '../../integrations/task-trackers/integration-card-connection'
import { usePickedPreflightCardStatuses } from '../../integrations/source-control/source-control-preflight-card-status'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useIntegrationProviderStatusRefresh } from '@/runtime/hosts/observations/use-integration-provider-status-refresh'
import { defaultScopeHost } from '@/runtime/hosts/selection/default-creation-host'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { SettingsRenderContext } from './settings-render-context'

type SectionGroupProps = {
  context: SettingsRenderContext
  t: Translate
}

type SettingsSectionGroupId =
  | 'capability'
  | 'setup-workflow'
  | 'git-task'
  | 'interface-primary'
  | 'interface-secondary'
  | 'remote-security'
  | 'advanced'
  | 'project'
  | 'bots'

const CAPABILITY_SECTIONS = new Set([
  'agents',
  'mcp-servers',
  'accounts',
  'orchestration',
  'linear',
  'computer-use',
  'voice'
])

const SETUP_WORKFLOW_SECTIONS = new Set([
  'orca-account',
  'setup-guide',
  'general',
  'integrations',
  'mobile',
  'automations',
  'artifacts',
  'share-skills',
  'shared-links',
  'session-history',
  'workspace-cleanup'
])

const GIT_TASK_SECTIONS = new Set(['git', 'tasks'])

const INTERFACE_PRIMARY_SECTIONS = new Set([
  'terminal',
  'quick-commands',
  'browser',
  'mobile-emulator',
  'floating-workspace'
])

const INTERFACE_SECONDARY_SECTIONS = new Set([
  'appearance',
  'chat',
  'input',
  'notifications',
  'shortcuts',
  'stats'
])

const REMOTE_SECURITY_SECTIONS = new Set(['servers', 'ssh', 'developer-permissions', 'privacy'])

const LazyCapabilityGroup = lazyWithPreload(() =>
  import('./settings-capability-section-renderers').then((m) => ({
    default: function CapabilitySettingsGroup({ context, t }: SectionGroupProps) {
      return (
        <>
          {m.renderAgentsSettingsSection(context, t)}
          {m.renderMcpServersSettingsSection(context, t)}
          {m.renderAccountsSettingsSection(context, t)}
          {m.renderOrchestrationSettingsSection(context, t)}
          {m.renderLinearSettingsSection(context, t)}
          {m.renderDesktopCapabilitySettingsSections(context, t)}
        </>
      )
    }
  }))
)

const LazySetupWorkflowGroup = lazyWithPreload(() =>
  import('./settings-setup-workflow-section-renderers').then((m) => ({
    default: function SetupWorkflowSettingsGroup({ context, t }: SectionGroupProps) {
      return (
        <>
          {m.renderOrcaAccountSettingsSection(context, t)}
          {m.renderSetupGuideSettingsSection(context, t)}
          {m.renderGeneralSettingsSection(context, t)}
          {m.renderWorkspaceCleanupSettingsSection(context, t)}
          {m.renderIntegrationsSettingsSection(context, t)}
          {m.renderMobileSettingsSection(context, t)}
          {m.renderAutomationsSettingsSection(context, t)}
          {m.renderArtifactsSettingsSection(context, t)}
          {m.renderShareSkillsSettingsSection(context, t)}
          {m.renderSharedLinksSettingsSection(context, t)}
          {m.renderSessionHistorySettingsSection(context, t)}
        </>
      )
    }
  }))
)

const LazyGitTaskGroup = lazyWithPreload(() =>
  import('./settings-git-task-section-renderers').then((m) => ({
    default: function GitTaskSettingsGroup({ context, t }: SectionGroupProps) {
      return (
        <>
          {m.renderGitSettingsSection(context, t)}
          {m.renderTasksSettingsSection(context, t)}
        </>
      )
    }
  }))
)

const LazyInterfacePrimaryGroup = lazyWithPreload(() =>
  import('./settings-interface-primary-section-renderers').then((m) => ({
    default: function InterfacePrimarySettingsGroup({ context, t }: SectionGroupProps) {
      return (
        <>
          {m.renderTerminalSettingsSection(context, t)}
          {m.renderQuickCommandsSettingsSection(context, t)}
          {m.renderBrowserSettingsSection(context, t)}
          {m.renderMobileEmulatorSettingsSection(context, t)}
          {m.renderFloatingWorkspaceSettingsSection(context, t)}
        </>
      )
    }
  }))
)

const LazyInterfaceSecondaryGroup = lazyWithPreload(() =>
  import('./settings-interface-secondary-section-renderers').then((m) => ({
    default: function InterfaceSecondarySettingsGroup({ context, t }: SectionGroupProps) {
      return (
        <>
          {m.renderAppearanceSettingsSection(context, t)}
          {m.renderChatSettingsSection(context)}
          {m.renderInputSettingsSection(context, t)}
          {m.renderNotificationsSettingsSection(context, t)}
          {m.renderShortcutsSettingsSection(context, t)}
          {m.renderStatsSettingsSection(context, t)}
        </>
      )
    }
  }))
)

const LazyRemoteSecurityGroup = lazyWithPreload(() =>
  import('./settings-remote-security-section-renderers').then((m) => ({
    default: function RemoteSecuritySettingsGroup({ context, t }: SectionGroupProps) {
      return (
        <>
          {m.renderServersSettingsSection(context, t)}
          {m.renderSshSettingsSection(context, t)}
          {m.renderPrivacySettingsSection(context, t)}
          {m.renderDeveloperPermissionsSettingsSection(context, t)}
        </>
      )
    }
  }))
)

const LazyAdvancedGroup = lazyWithPreload(() =>
  import('./settings-advanced-section-renderers').then((m) => ({
    default: function AdvancedSettingsGroup({ context, t }: SectionGroupProps) {
      return (
        <>
          {m.renderAdvancedSettingsSection(context, t)}
          {m.renderExperimentalSettingsSection(context, t)}
          {m.renderDevSettingsSection(context, t)}
          {m.renderPluginsSettingsSection(context)}
        </>
      )
    }
  }))
)

const LazyProjectGroup = lazyWithPreload(() =>
  import('./settings-project-section-renderer').then((m) => ({
    default: function ProjectSettingsGroup({ context, t }: SectionGroupProps) {
      return <>{m.renderProjectSettingsSections(context, t)}</>
    }
  }))
)

const LazyBotsGroup = lazyWithPreload(() =>
  import('../bots/settings-bots-section-renderer').then((m) => ({
    default: function BotsSettingsGroup({ context }: SectionGroupProps) {
      return <>{m.renderBotsSettingsSections(context)}</>
    }
  }))
)

const GROUP_COMPONENTS: Record<SettingsSectionGroupId, typeof LazyCapabilityGroup> = {
  capability: LazyCapabilityGroup,
  'setup-workflow': LazySetupWorkflowGroup,
  'git-task': LazyGitTaskGroup,
  'interface-primary': LazyInterfacePrimaryGroup,
  'interface-secondary': LazyInterfaceSecondaryGroup,
  'remote-security': LazyRemoteSecurityGroup,
  advanced: LazyAdvancedGroup,
  project: LazyProjectGroup,
  bots: LazyBotsGroup
}

export function resolveSettingsSectionGroup(sectionId: string): SettingsSectionGroupId {
  if (CAPABILITY_SECTIONS.has(sectionId)) {
    return 'capability'
  }
  if (SETUP_WORKFLOW_SECTIONS.has(sectionId)) {
    return 'setup-workflow'
  }
  if (GIT_TASK_SECTIONS.has(sectionId)) {
    return 'git-task'
  }
  if (INTERFACE_PRIMARY_SECTIONS.has(sectionId)) {
    return 'interface-primary'
  }
  if (INTERFACE_SECONDARY_SECTIONS.has(sectionId)) {
    return 'interface-secondary'
  }
  if (REMOTE_SECURITY_SECTIONS.has(sectionId)) {
    return 'remote-security'
  }
  if (
    sectionId === PROJECT_SETTINGS_SECTION_ID ||
    sectionId.startsWith('repo-') ||
    sectionId.startsWith('group-')
  ) {
    return 'project'
  }
  if (isBotsSettingsSection(sectionId)) {
    return 'bots'
  }
  return 'advanced'
}

export function preloadSettingsSectionGroup(sectionId: string): void {
  void GROUP_COMPONENTS[resolveSettingsSectionGroup(sectionId)].preload()
}

function useSharedIntegrationConnections({ model, navigation, view }: SettingsRenderContext) {
  const { settingsHostScope: hostScope } = model
  const isWeb = isWebClientLocation()
  const defaultIsLocal = useAppStoreKey('settings', (s) => defaultScopeHost(s).kind === 'local')
  // A server, the default one too, is read and changed by its own id and pairing.
  const ownedByApp = isWeb || (hostScope.target.kind === 'local' && defaultIsLocal)
  // Visited sections stay mounted; only those of the open page that match the search are on screen.
  const shown = navigation.activePageSectionIds.filter(view.isSectionMounted)
  const showsAll = shown.includes('integrations') || shown.includes('tasks')
  const scope = showsAll ? hostScope : NO_PICKED_HOST
  const linearScope = shown.includes('linear') ? hostScope : scope
  const reviewScope = isWeb && showsAll ? undefined : scope
  const usesStorePreflight = useIntegrationProviderStatusRefresh(scope, reviewScope)
  const preflight = usePickedPreflightCardStatuses(usesStorePreflight ? undefined : reviewScope)
  const linear = usePickedHostLinearConnection(ownedByApp ? NO_PICKED_HOST : linearScope)
  const jira = usePickedHostJiraConnection(ownedByApp ? NO_PICKED_HOST : scope)
  const trackers = ownedByApp ? null : { linear, jira }
  return { target: hostScope.target, preflight, ...trackers }
}

/** The sections of one page share one read of the picked host, so a key added in one shows in all. */
export function PickedIntegrationConnections({
  context,
  children
}: React.PropsWithChildren<Pick<SectionGroupProps, 'context'>>): React.JSX.Element {
  const connections = useSharedIntegrationConnections(context)
  return (
    <PickedIntegrationConnectionsContext.Provider value={connections}>
      {children}
    </PickedIntegrationConnectionsContext.Provider>
  )
}

export function LazyActiveSettingsSections({ context, t }: SectionGroupProps): React.JSX.Element {
  const { model } = context
  const { activeSectionId } = model
  useEffect(() => {
    getSettingsPageDefinition(activeSectionId)?.nested?.forEach(preloadSettingsSectionGroup)
  }, [activeSectionId])
  const activeGroups = [
    ...new Set(context.navigation.activePageSectionIds.map(resolveSettingsSectionGroup))
  ]
  const [mountedGroups, setMountedGroups] =
    useState<readonly SettingsSectionGroupId[]>(activeGroups)
  const requiredGroups: SettingsSectionGroupId[] = [...activeGroups]
  // Preserve forceVisible dirty-prompt sections so unsaved changes remain reachable across navigation.
  if (model.hasUnsavedCommitPromptChanges || model.hasUnsavedBranchPromptChanges) {
    requiredGroups.push('git-task')
  }
  if (model.hasUnsavedChatPromptChanges) {
    requiredGroups.push('interface-secondary')
  }
  // Latch visited groups for the Settings session so panes like Plugins retain in-flight/detail state across switches.
  if (requiredGroups.some((groupId) => !mountedGroups.includes(groupId))) {
    setMountedGroups([...new Set([...mountedGroups, ...requiredGroups])])
  }
  const groupsToRender = [...new Set([...requiredGroups, ...mountedGroups])]
  return (
    <Suspense
      fallback={
        <div className="flex min-h-[16rem] items-center justify-center text-sm text-muted-foreground">
          {t('auto.components.settings.Settings.c7ad095d96', 'Loading settings...')}
        </div>
      }
    >
      <PickedIntegrationConnections context={context}>
        {groupsToRender.map((groupId) => {
          const GroupComponent = GROUP_COMPONENTS[groupId]
          return <GroupComponent key={groupId} context={context} t={t} />
        })}
      </PickedIntegrationConnections>
    </Suspense>
  )
}
