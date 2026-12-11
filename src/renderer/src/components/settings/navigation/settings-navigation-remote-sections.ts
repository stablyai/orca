import { projectGroupHookOwner } from '../../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import { getRepositoryGitHooksSearchEntries } from '@/components/settings/repository/hooks/repository-git-hooks-search-entries'
import { getAdvancedPaneSearchEntries } from '@/components/settings/advanced/advanced-search'
import { getDeveloperPermissionsPaneSearchEntries } from '@/components/settings/developer-permissions/developer-permissions-search'
import { getExperimentalPaneSearchEntries } from '@/components/settings/advanced/experimental-search'
import { getWslHostsSearchEntries } from '@/components/settings/wsl/hosts/wsl-hosts-search'
import {
  getPluginsPaneSearchEntries,
  getPluginsSectionPresentation
} from '@/components/settings/plugins/plugins-search'
import { getPrivacyPaneSearchEntries } from '@/components/settings/privacy/privacy-search'
import { getRepositoryPaneSearchEntries } from '@/components/settings/repository/repository-search'
import { buildSettingsProjectList } from '@/components/settings/navigation/settings-project-list'
import { getSettingsGroupSectionId } from '@/components/settings/navigation/settings-project-tree'
import { groupSettingsCheckoutsByHost } from './settings-checkout-list'
import { getSshPaneSearchEntries } from '@/components/settings/ssh/ssh-search'
import { getPortsPaneSearchEntries } from '@/components/settings/ports/ports-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  PROJECT_SETTINGS_SECTION_ID,
  type SettingsNavSection
} from '@/components/settings/navigation/settings-navigation-types'
import { getRepoKindLabel } from '../../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../../shared/repository/repo-types'
import {
  Blocks,
  Bug,
  Cable,
  FlaskConical,
  FolderGit2,
  Lock,
  Plug,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Wrench
} from 'lucide-react'
import type { SettingsNavigationBuildOptions } from './settings-navigation-build-options'

export function buildRemoteSettingsSections(
  {
    isMac,
    isWebClient,
    isDev,
    optInOnlyExperiments,
    accountSelfDeleteAvailable = false
  }: SettingsNavigationBuildOptions,
  runtimeEnvironmentsSearchEntry: SettingsNavSection['searchEntries'][number],
  t: Translate = translate
): SettingsNavSection[] {
  const showDesktopOnlySettings = !isWebClient
  return [
    ...(showDesktopOnlySettings
      ? [
          {
            id: 'ssh',
            title: t('auto.hooks.useSettingsNavigationMetadata.94a5afe910', 'SSH hosts'),
            description: t(
              'auto.hooks.useSettingsNavigationMetadata.31e57d1c70',
              'Use existing machines over SSH for files, terminals, Git, and workspaces.'
            ),
            icon: Cable,
            searchEntries: getSshPaneSearchEntries(),
            group: 'remote'
          }
        ]
      : []),
    {
      id: 'servers',
      title: t('auto.hooks.useSettingsNavigationMetadata.de0c2907a1', 'Remote Orca servers'),
      description: isWebClient
        ? t('auto.components.settings.Settings.7686cb5c36', 'Connect to a saved Orca server.')
        : t(
            'auto.components.settings.Settings.remoteServersDescription',
            'Work on another machine from here.'
          ),
      icon: Server,
      searchEntries: [runtimeEnvironmentsSearchEntry, ...getWslHostsSearchEntries()],
      group: 'remote'
    },
    ...(showDesktopOnlySettings
      ? [
          {
            id: 'ports',
            title: t('auto.hooks.useSettingsNavigationMetadata.portsTitle', 'Ports'),
            description: t(
              'auto.hooks.useSettingsNavigationMetadata.portsDescriptionSandboxes',
              'Forward dev servers in sandboxes and on remote hosts to this computer.'
            ),
            icon: Plug,
            searchEntries: getPortsPaneSearchEntries(),
            group: 'remote'
          }
        ]
      : []),
    ...(showDesktopOnlySettings && isMac
      ? [
          {
            id: 'developer-permissions',
            title: t('auto.hooks.useSettingsNavigationMetadata.d91ae31fbd', 'macOS permissions'),
            description: t(
              'auto.hooks.useSettingsNavigationMetadata.65ec7d1968',
              'macOS privacy access for terminal-launched developer tools.'
            ),
            icon: ShieldCheck,
            searchEntries: getDeveloperPermissionsPaneSearchEntries(),
            group: 'security'
          }
        ]
      : []),
    {
      id: 'privacy',
      title: t('auto.hooks.useSettingsNavigationMetadata.3618579df6', 'Privacy & telemetry'),
      description: t(
        'auto.hooks.useSettingsNavigationMetadata.8400cfe1c1',
        'Anonymous usage data and telemetry controls.'
      ),
      icon: Lock,
      searchEntries: getPrivacyPaneSearchEntries(),
      group: 'security'
    },
    ...(showDesktopOnlySettings
      ? [
          {
            id: 'advanced',
            title: t('auto.hooks.useSettingsNavigationMetadata.580a04cd81', 'Advanced'),
            description: t(
              'auto.hooks.useSettingsNavigationMetadata.e338c507c1',
              'Low-level compatibility settings for troubleshooting.'
            ),
            icon: Wrench,
            searchEntries: getAdvancedPaneSearchEntries({
              includeDeleteAccount: accountSelfDeleteAvailable
            }),
            group: 'advanced'
          }
        ]
      : []),
    // Packaged/web builds must reject dev navigation even when callers pass isDev=true.
    ...(showDesktopOnlySettings && import.meta.env.DEV && isDev
      ? [
          {
            id: 'dev',
            title: t('auto.hooks.useSettingsNavigationMetadata.dev', 'Dev tools'),
            description: t(
              'auto.hooks.useSettingsNavigationMetadata.devDescription',
              'Dev-only tools for exercising UI states.'
            ),
            // Use a distinct icon from sibling Advanced settings so adjacent rows remain distinguishable.
            icon: Bug,
            searchEntries: getDevToolsPaneSearchEntries(t),
            group: 'advanced',
            badge: t('auto.hooks.useSettingsNavigationMetadata.devBadge', 'Dev')
          }
        ]
      : []),
    {
      id: 'experimental',
      title: t('auto.hooks.useSettingsNavigationMetadata.225071c560', 'Experimental'),
      description: t(
        'auto.hooks.useSettingsNavigationMetadata.4a728cd56b',
        'New features that are still taking shape. Give them a try.'
      ),
      icon: FlaskConical,
      searchEntries: getExperimentalPaneSearchEntries(optInOnlyExperiments),
      group: 'experimental'
    },
    ...(showDesktopOnlySettings
      ? [
          {
            id: 'plugins',
            title: t('auto.hooks.useSettingsNavigationMetadata.pluginsTitle', 'Plugins'),
            description: t(
              'auto.hooks.useSettingsNavigationMetadata.pluginsDescription',
              'Install and manage Orca plugins (Alpha).'
            ),
            icon: Blocks,
            searchEntries: getPluginsPaneSearchEntries(),
            group: 'experimental',
            badge: getPluginsSectionPresentation(t).badge
          }
        ]
      : [])
  ]
}

/** One page per project, last in Settings as projects are last in the sidebar. */
export function buildProjectSettingsSections(
  {
    isLocalWindowsHost,
    repos,
    projectGroups = [],
    projectGrouping
  }: SettingsNavigationBuildOptions,
  reposById: ReadonlyMap<string, Repo>,
  t: Translate = translate
): SettingsNavSection[] {
  // Collapse host-specific repo rows to one project entry using the same inputs as settings panes.
  const projectSettingsTitle = t('settings.breadcrumb.projectSettings', 'Project Settings')
  const projectSettingsDescription = t(
    'settings.projects.overviewDescription',
    'Choose a project to configure its repositories, secrets, hooks, and workspace defaults.'
  )
  return [
    {
      id: PROJECT_SETTINGS_SECTION_ID,
      title: projectSettingsTitle,
      description: projectSettingsDescription,
      icon: FolderGit2,
      searchEntries: [
        {
          title: projectSettingsTitle,
          description: projectSettingsDescription
        }
      ],
      group: 'repositories'
    },
    ...projectGroups.flatMap((group) => {
      const owner = projectGroupHookOwner(group)
      return owner
        ? [
            {
              id: getSettingsGroupSectionId(owner.id),
              title: group.settingsLabel ?? group.name,
              description: owner.path,
              icon: SlidersHorizontal,
              searchEntries: getRepositoryGitHooksSearchEntries(owner, t, {
                showArchive: group.supportsArchiveHooks === true
              }),
              group: 'repositories'
            }
          ]
        : []
    }),
    ...buildSettingsProjectList(repos, projectGrouping).map((settingsProject) => {
      const { project, representativeRepoId, setups } = settingsProject
      const representativeRepo = reposById.get(representativeRepoId) ?? repos[0]
      const hostCount = groupSettingsCheckoutsByHost(setups).length
      const hostSummary =
        hostCount > 1
          ? t('auto.hooks.useSettingsNavigationMetadata.projectHostsSummary', '{{value0}} hosts', {
              value0: hostCount
            })
          : (setups[0]?.path ?? representativeRepo.path)
      const searchEntries = getRepositoryPaneSearchEntries(
        representativeRepo,
        // Local projects live on this desktop, whichever host the Settings scope shows.
        { windowsRuntimeSupported: isLocalWindowsHost },
        t
      )
      return {
        id: `repo-${representativeRepoId}`,
        title: project.displayName,
        description: `${getRepoKindLabel(project)} • ${hostSummary}`,
        icon: SlidersHorizontal,
        searchEntries,
        group: 'repositories'
      }
    })
  ]
}

function getDevToolsPaneSearchEntries(
  t: Translate = translate
): SettingsNavSection['searchEntries'] {
  return [
    {
      title: t(
        'auto.hooks.useSettingsNavigationMetadata.devSearchNotificationPlayground',
        'Notification playground'
      ),
      description: t(
        'auto.hooks.useSettingsNavigationMetadata.devSearchNotificationPlaygroundDescription',
        'Trigger representative toast and notification UI states.'
      ),
      keywords: [
        t('auto.hooks.useSettingsNavigationMetadata.devSearchKeywordDev', 'dev'),
        t('auto.hooks.useSettingsNavigationMetadata.devSearchKeywordToast', 'toast'),
        t('auto.hooks.useSettingsNavigationMetadata.devSearchKeywordSonner', 'sonner'),
        t('auto.hooks.useSettingsNavigationMetadata.devSearchKeywordError', 'error'),
        t('auto.hooks.useSettingsNavigationMetadata.devSearchKeywordNotification', 'notification')
      ]
    }
  ]
}
