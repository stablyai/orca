import { LinearIcon } from '@/components/icons/LinearIcon'
import { getAccountsPaneSearchEntries } from '@/components/settings/accounts/accounts-search'
import { getAgentsPaneSearchEntries } from '@/components/settings/agents/agents-search'
import { getComputerUsePaneSearchEntries } from '@/components/settings/computer-use/computer-use-search'
import { getGeneralPaneSearchEntries } from '@/components/settings/general/general-search'
import { getIntegrationsPaneSearchEntries } from '@/components/settings/integrations/integrations-search'
import { getLinearAgentSkillPaneSearchEntries } from '@/components/settings/skills/linear/linear-agent-skill-search'
import { getMcpServersPaneSearchEntries } from '@/components/settings/mcp-servers/mcp-servers-search'
import { getMobileSettingsPaneSearchEntries } from '@/components/settings/mobile/mobile-settings-search'
import { getOrcaAccountSettingsSearchEntries } from '@/components/settings/accounts/orca/orca-account-settings-search'
import { GeneralHomeIcon } from '@/components/settings/page/general-home-icon'
import { OrcaLogoSettingsIcon } from '@/components/settings/page/orca-logo-settings-icon'
import { getOrchestrationPaneSearchEntries } from '@/components/settings/orchestration/orchestration-search'
import { getVoicePaneSearchEntries } from '@/components/settings/voice/voice-pane-search'
import { getWebVoicePaneSearchEntries } from '@/components/settings/voice/web-voice-pane-search'
import { getWorkspaceCleanupSettingsSearchEntries } from '@/components/settings/workspace-cleanup/workspace-cleanup-settings-search'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { SettingsNavSection } from '@/components/settings/navigation/settings-navigation-types'
import {
  Blocks,
  Bot,
  BrushCleaning,
  CircleUserRound,
  Mic,
  MousePointerClick,
  Network,
  Plug,
  Smartphone,
  UserCog
} from 'lucide-react'
import type { SettingsNavigationBuildOptions } from './settings-navigation-build-options'

export function buildCapabilitySettingsSections(
  {
    isLocalWindowsHost,
    isWebClient,
    isLinearConnected,
    mcpServersAvailable = false,
    promptCacheTimerEnabled = false,
    showZcodeCliSetup = !isWebClient
  }: SettingsNavigationBuildOptions,
  t: Translate = translate
): SettingsNavSection[] {
  const showDesktopOnlySettings = !isWebClient
  return [
    {
      id: 'agents',
      title: t('auto.hooks.useSettingsNavigationMetadata.b49abbd2f7', 'Agents'),
      description: t(
        'auto.hooks.useSettingsNavigationMetadata.4121f7a0a2',
        'Manage AI agents, set a default, and customize commands.'
      ),
      icon: Bot,
      searchEntries: getAgentsPaneSearchEntries({
        includeAgentAwake: !isWebClient,
        includeAgentChatChoice: !isWebClient,
        includeAgentRuntime: isLocalWindowsHost,
        includeAgentWorkspaceTrust: !isWebClient,
        includeDeleteAgentHistory: !isWebClient,
        includeCodexTerminalServerIsolation: !isWebClient,
        includeAgentCacheTimerDuration: promptCacheTimerEnabled
      }),
      group: 'capabilities'
    },
    ...(mcpServersAvailable
      ? [
          {
            id: 'mcp-servers',
            title: t('settings.mcpServers.title', 'MCP servers'),
            description: t(
              'settings.mcpServers.description',
              'Servers your agents can use. Changes apply to new sessions.'
            ),
            icon: Plug,
            searchEntries: getMcpServersPaneSearchEntries(t),
            group: 'capabilities' as const
          }
        ]
      : []),
    {
      id: 'accounts',
      title: t('auto.hooks.useSettingsNavigationMetadata.f70ac54d38', 'AI Provider Accounts'),
      description: t(
        'settings.navigation.accounts.description',
        'Optional account switching and usage setup for Claude, Codex, Gemini, Antigravity, OpenCode Go, MiniMax, and Grok.'
      ),
      icon: UserCog,
      searchEntries: getAccountsPaneSearchEntries({ includeZcodeCliSetup: showZcodeCliSetup }),
      group: 'capabilities'
    },
    {
      id: 'orchestration',
      title: t('auto.hooks.useSettingsNavigationMetadata.58a868e8e4', 'Orchestration'),
      description: t(
        'auto.hooks.useSettingsNavigationMetadata.cd50cec5d7',
        'Coordinate multiple coding agents through Orca.'
      ),
      icon: Network,
      searchEntries: getOrchestrationPaneSearchEntries({
        includeLocalRuntimeSettings: !isWebClient
      }),
      group: 'capabilities'
    },
    // Expose only with connected Linear; its skill needs linked provider capability.
    ...(isLinearConnected
      ? [
          {
            id: 'linear',
            title: t('auto.hooks.useSettingsNavigationMetadata.linearTitle', 'Linear'),
            description: t(
              'auto.hooks.useSettingsNavigationMetadata.linearDescription',
              'How Linear works in Orca, setup checklist, agent skill, and example prompts.'
            ),
            icon: LinearIcon,
            searchEntries: getLinearAgentSkillPaneSearchEntries(),
            group: 'capabilities'
          }
        ]
      : []),
    ...(showDesktopOnlySettings
      ? [
          {
            id: 'computer-use',
            title: t('auto.hooks.useSettingsNavigationMetadata.b35e92364b', 'Computer Use'),
            description: t(
              'auto.hooks.useSettingsNavigationMetadata.0059bd17f3',
              'Enable agents to control any app on your computer.'
            ),
            icon: MousePointerClick,
            searchEntries: getComputerUsePaneSearchEntries(),
            group: 'capabilities'
          },
          {
            id: 'voice',
            title: t('auto.hooks.useSettingsNavigationMetadata.6a50cdcd7c', 'Voice'),
            description: t(
              'auto.hooks.useSettingsNavigationMetadata.8ac3de82f5',
              'Local speech-to-text dictation with on-device models.'
            ),
            icon: Mic,
            searchEntries: getVoicePaneSearchEntries(),
            group: 'capabilities'
          }
        ]
      : [
          {
            id: 'voice',
            title: t('auto.hooks.useSettingsNavigationMetadata.6a50cdcd7c', 'Voice'),
            description: t(
              'components.settings.voice.web.navDescription',
              'Dictate with the microphone through a cloud provider on the server.'
            ),
            icon: Mic,
            searchEntries: getWebVoicePaneSearchEntries(),
            group: 'capabilities'
          }
        ])
  ]
}

export function buildSetupSettingsSections(
  {
    isLocalWindowsHost,
    isWebClient,
    defaultWorktreeHostAvailable = false,
    showUpdateDelay = true,
    showRemoteServerUpdates = false
  }: SettingsNavigationBuildOptions,
  t: Translate = translate
): SettingsNavSection[] {
  const showDesktopOnlySettings = !isWebClient
  return [
    ...(showDesktopOnlySettings
      ? [
          {
            id: 'orca-account',
            title: t('auto.components.settings.orcaAccount.title', 'Orca Account'),
            description: t(
              'auto.components.settings.orcaAccount.description',
              'Share work instantly and reach your desktop from Orca Mobile wherever you are.'
            ),
            icon: CircleUserRound,
            searchEntries: getOrcaAccountSettingsSearchEntries(),
            group: 'setup'
          }
        ]
      : []),
    {
      id: 'setup-guide',
      title: t('auto.hooks.useSettingsNavigationMetadata.ded9e9032f', 'Onboarding checklist'),
      description: t(
        'auto.hooks.useSettingsNavigationMetadata.5f32ac08f3',
        'Finish the onboarding checklist for core Orca workflows.'
      ),
      icon: OrcaLogoSettingsIcon,
      searchEntries: [
        {
          title: t('auto.hooks.useSettingsNavigationMetadata.ded9e9032f', 'Onboarding checklist'),
          description: t(
            'auto.hooks.useSettingsNavigationMetadata.17005c73d4',
            'Open the onboarding checklist for setup and milestone steps.'
          ),
          keywords: [
            t('auto.hooks.useSettingsNavigationMetadata.ea0b1bc7b8', 'setup guide'),
            t('auto.hooks.useSettingsNavigationMetadata.0505d0df29', 'get started with Orca'),
            t('auto.hooks.useSettingsNavigationMetadata.724c440e72', 'getting started')
          ]
        }
      ],
      group: 'setup'
    },
    {
      id: 'general',
      title: t('auto.hooks.useSettingsNavigationMetadata.13241992bd', 'General'),
      description: t(
        'auto.hooks.useSettingsNavigationMetadata.2cd4ea75da',
        'Workspace defaults, app setup, and maintenance.'
      ),
      icon: GeneralHomeIcon,
      searchEntries: getGeneralPaneSearchEntries({
        includeProjectRuntime: isLocalWindowsHost,
        includeDefaultWorktreeHost: defaultWorktreeHostAvailable,
        includeAutomaticUpdates: showDesktopOnlySettings,
        includeUpdateDelay: showUpdateDelay,
        includeRemoteServerUpdates: showRemoteServerUpdates
      }),
      group: 'interface'
    },
    ...(showDesktopOnlySettings
      ? [
          {
            id: 'workspace-cleanup',
            title: t('components.settings.workspaceCleanup.title', 'Workspace Cleanup'),
            description: t(
              'components.settings.workspaceCleanup.description',
              "Remove workspaces you're done with. Before removing anything, Orca checks again for unsaved work."
            ),
            icon: BrushCleaning,
            searchEntries: getWorkspaceCleanupSettingsSearchEntries(),
            group: 'setup'
          }
        ]
      : []),
    {
      id: 'integrations',
      title: t('auto.hooks.useSettingsNavigationMetadata.2b043783ef', 'Integrations'),
      description: t(
        'auto.hooks.useSettingsNavigationMetadata.33a5e1d597',
        'Connect GitHub, GitLab, Linear, and source-hosting services.'
      ),
      icon: Blocks,
      searchEntries: getIntegrationsPaneSearchEntries(),
      group: 'setup'
    },
    ...(showDesktopOnlySettings
      ? [
          {
            id: 'mobile',
            title: t('auto.hooks.useSettingsNavigationMetadata.1cd25673df', 'Mobile'),
            description: t(
              'auto.hooks.useSettingsNavigationMetadata.95a1886d94',
              'Control terminals and agents from your phone.'
            ),
            icon: Smartphone,
            searchEntries: getMobileSettingsPaneSearchEntries(),
            group: 'setup'
          }
        ]
      : [])
  ]
}
