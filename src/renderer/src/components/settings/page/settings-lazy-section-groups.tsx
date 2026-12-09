import React, { Suspense, useState } from 'react'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import type { Translate } from '@/i18n/use-translate'
import { PROJECT_SETTINGS_SECTION_ID } from '../navigation/settings-navigation-types'
import { isBotsSettingsSection } from '../bots/bot-settings-section-ids'
import type { SettingsRenderContext } from './settings-render-context'
import {
  isOrcaCloudSettingsSection,
  LazyOrcaCloudSettingsGroup
} from './settings-orca-cloud-lazy-section-group'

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
  | 'orca-cloud'

const CAPABILITY_SECTIONS = new Set([
  'agents',
  'mcp-servers',
  'accounts',
  'agent-api-keys',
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

const REMOTE_SECURITY_SECTIONS = new Set([
  'servers',
  'ssh',
  'ports',
  'developer-permissions',
  'privacy'
])

const LazyCapabilityGroup = lazyWithPreload(() =>
  Promise.all([
    import('./settings-capability-section-renderers'),
    import('./settings-orca-cloud-agent-accounts-sections')
  ]).then(([m, cloud]) => ({
    default: function CapabilitySettingsGroup({ context, t }: SectionGroupProps) {
      return (
        <>
          {m.renderAgentsSettingsSection(context, t)}
          {m.renderMcpServersSettingsSection(context, t)}
          {m.renderAccountsSettingsSection(
            context,
            t,
            cloud.orcaCloudAgentAccountsParts(context, t),
            cloud.orcaCloudAgentAccountsLead(context)
          )}
          {m.renderAgentApiKeysSettingsSection(context, t)}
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
          {m.renderPortsSettingsSection(context, t)}
          {m.renderDeveloperPermissionsSettingsSection(context, t)}
          {m.renderPrivacySettingsSection(context, t)}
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
          {m.renderDevSettingsSection(context, t)}
          {m.renderExperimentalSettingsSection(context, t)}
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

const GROUP_ORDER: readonly SettingsSectionGroupId[] = [
  'capability',
  'setup-workflow',
  'orca-cloud',
  'bots',
  'git-task',
  'interface-primary',
  'interface-secondary',
  'remote-security',
  'advanced',
  'project'
]

const GROUP_COMPONENTS: Record<SettingsSectionGroupId, typeof LazyCapabilityGroup> = {
  capability: LazyCapabilityGroup,
  'setup-workflow': LazySetupWorkflowGroup,
  'git-task': LazyGitTaskGroup,
  'interface-primary': LazyInterfacePrimaryGroup,
  'interface-secondary': LazyInterfaceSecondaryGroup,
  'remote-security': LazyRemoteSecurityGroup,
  advanced: LazyAdvancedGroup,
  project: LazyProjectGroup,
  bots: LazyBotsGroup,
  'orca-cloud': LazyOrcaCloudSettingsGroup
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
  if (isOrcaCloudSettingsSection(sectionId)) {
    return 'orca-cloud'
  }
  return 'advanced'
}

export function preloadSettingsSectionGroup(sectionId: string): void {
  void GROUP_COMPONENTS[resolveSettingsSectionGroup(sectionId)].preload()
}

export function LazyActiveSettingsSections({ context, t }: SectionGroupProps): React.JSX.Element {
  const { model } = context
  const activeGroup = resolveSettingsSectionGroup(model.activeSectionId)
  const [mountedGroups, setMountedGroups] = useState<readonly SettingsSectionGroupId[]>(() => [
    activeGroup
  ])
  const requiredGroups: SettingsSectionGroupId[] = [activeGroup]
  // Preserve forceVisible dirty-prompt sections so unsaved changes remain reachable across navigation.
  if (model.hasUnsavedCommitPromptChanges || model.hasUnsavedBranchPromptChanges) {
    requiredGroups.push('git-task')
  }
  if (model.hasUnsavedChatPromptChanges) {
    requiredGroups.push('interface-secondary')
  }
  // Latch visited groups for the Settings session so panes like Plugins retain in-flight/detail state across switches.
  if (requiredGroups.some((groupId) => !mountedGroups.includes(groupId))) {
    const next = new Set(mountedGroups)
    for (const groupId of requiredGroups) {
      next.add(groupId)
    }
    setMountedGroups(GROUP_ORDER.filter((groupId) => next.has(groupId)))
  }
  const groupsToRender = GROUP_ORDER.filter(
    (groupId) => mountedGroups.includes(groupId) || requiredGroups.includes(groupId)
  )
  return (
    <Suspense
      fallback={
        <div className="flex min-h-[16rem] items-center justify-center text-sm text-muted-foreground">
          {t('auto.components.settings.Settings.c7ad095d96', 'Loading settings...')}
        </div>
      }
    >
      {groupsToRender.map((groupId) => {
        const GroupComponent = GROUP_COMPONENTS[groupId]
        return <GroupComponent key={groupId} context={context} t={t} />
      })}
    </Suspense>
  )
}
