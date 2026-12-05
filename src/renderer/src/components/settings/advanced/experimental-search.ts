import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { SettingsSearchEntry } from '../search/settings-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { getAppRailSearchEntry } from '../../app-rail/app-rail-search-entry'
import { getActivityCenterSearchEntry } from '../../activity/settings/activity-center-search-entry'
import { getEphemeralVmsSearchEntry } from '../virtual-machines/recipes/ephemeral-vms-search'
import { getWslHostsExperimentalSearchEntry } from '../wsl/hosts/wsl-hosts-experimental-search'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'

/** Only a desktop's own chats read the switch: a web client's chats run on a host the switch
 *  never reaches. */
export function sharedCodexServersSettingAvailable(): boolean {
  return !isWebClientLocation()
}

export const getExperimentalSearchEntry = createLocalizedCatalog(
  () =>
    ({
      pet: {
        title: translate('auto.components.settings.experimental.search.87d99e634b', 'Pet'),
        description: translate(
          'auto.components.settings.experimental.search.6b5a56ac35',
          'Floating animated pet in the bottom-right corner.'
        ),
        keywords: [
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.0d24759f14',
            'experimental'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.051203d37c',
            'pet'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.b54cea709b',
            'sidekick'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.2a33975d72',
            'mascot'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.9f5609bfb8',
            'overlay'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.65df471ab2',
            'animated'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.791fefc0b0',
            'corner'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.9af7a518db',
            'character'
          )
        ]
      },
      agentDashboard: {
        title: translate(
          'auto.components.settings.experimental.search.agentDashboard.eaf17a7214',
          'Agent dashboard'
        ),
        description: translate(
          'auto.components.settings.experimental.search.agentDashboard.description',
          'Kanban board for monitoring agents across worktrees, in-window or as a pop-out.'
        ),
        keywords: [
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.0d24759f14',
            'experimental'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.agentDashboard.agent',
            'agent'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.agentDashboard.dashboard',
            'dashboard'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.agentDashboard.kanban',
            'kanban'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.agentDashboard.popout',
            'pop-out'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.agentDashboard.board',
            'board'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.agentDashboard.inWindow',
            'in-window'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.agentDashboard.worktrees',
            'worktrees'
          )
        ]
      },
      terminalAttention: {
        title: translate(
          'auto.components.settings.experimental.search.9e4ddf776d',
          'Terminal attention'
        ),
        description: translate(
          'auto.components.settings.experimental.search.11877246fc',
          'Persistent pane highlight for terminal bell and agent-completion events.'
        ),
        keywords: [
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.0d24759f14',
            'experimental'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.9bb3bd5098',
            'terminal'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.01567f19ca',
            'attention'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.268e99d957',
            'highlight'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.edc49480a1',
            'pane'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.8facf10138',
            'bell'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.7695fd30e9',
            'notification'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.5f067ba0f9',
            'agent'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.f10d307468',
            'completion'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.7b79081695',
            'unread'
          )
        ]
      },
      sharedCodexServers: {
        title: translate(
          'auto.components.settings.experimental.search.sharedCodexServers.title',
          'Shared Codex servers'
        ),
        description: translate(
          'auto.components.settings.experimental.search.sharedCodexServers.description',
          'Codex chats with the same setup share one background process instead of starting one per chat.'
        ),
        keywords: [
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.0d24759f14',
            'experimental'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.sharedCodexServers.codex',
            'codex'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.sharedCodexServers.memory',
            'memory'
          )
        ]
      },
      agentHibernation: {
        title: translate(
          'auto.components.settings.experimental.search.agentHibernation.title',
          'Agent sleep'
        ),
        description: translate(
          'auto.components.settings.experimental.search.agentHibernation.description',
          'Stops idle background agent terminals after the configured idle window and resumes supported sessions when opened again. Agent sleep preserves launch options for agents started by Orca; manually started agents may resume with current Orca defaults.'
        ),
        keywords: [
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.0d24759f14',
            'experimental'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.agentHibernation.agent',
            'agent'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.agentHibernation.agents',
            'agents'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.agentHibernation.sleep',
            'sleep'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.agentHibernation.minutes',
            'minutes'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.agentHibernation.terminal',
            'terminal'
          )
        ]
      },
      accountSwitching: {
        title: translate('accounts.experiment.title', 'Account order and auto-switching'),
        description: translate(
          'accounts.experiment.description',
          'Reorder saved accounts and opt in to automatic switching.'
        ),
        keywords: []
      },
      rustTerminalHost: {
        title: translate(
          'auto.components.settings.experimental.search.rustTerminalHost.title',
          'Rust terminal host'
        ),
        description: translate(
          'auto.components.settings.experimental.search.rustTerminalHost.description',
          'Runs new terminals through the native Rust PTY host instead of node-pty. Applies to terminals started after you change it; existing terminals stay running.'
        ),
        keywords: [
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.0d24759f14',
            'experimental'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.rustTerminalHost.rust',
            'rust'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.rustTerminalHost.terminal',
            'terminal'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.rustTerminalHost.pty',
            'pty'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.rustTerminalHost.host',
            'host'
          ),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.rustTerminalHost.shell',
            'shell'
          )
        ]
      },
      appRail: getAppRailSearchEntry(),
      activityCenter: getActivityCenterSearchEntry(),
      ephemeralVms: getEphemeralVmsSearchEntry()
    }) satisfies Record<string, SettingsSearchEntry>
)

/** Experiments new users no longer see. Their rows and search entries stay only for people who
 *  already turned them on, so nobody loses a feature they use. */
export type OptInOnlyExperimentKey = 'agentDashboard' | 'terminalAttention'

export type OptInOnlyExperimentVisibility = Record<OptInOnlyExperimentKey, boolean>

export function getOptInOnlyExperimentVisibility(
  settings:
    | Partial<
        Pick<GlobalSettings, 'experimentalAgentDashboardPopout' | 'experimentalTerminalAttention'>
      >
    | null
    | undefined
): OptInOnlyExperimentVisibility {
  return {
    agentDashboard: settings?.experimentalAgentDashboardPopout === true,
    terminalAttention: settings?.experimentalTerminalAttention === true
  }
}

function isOptInOnlyExperimentKey(key: string): key is OptInOnlyExperimentKey {
  return key === 'agentDashboard' || key === 'terminalAttention'
}

const getAvailableExperimentalSearchEntries = createLocalizedCatalog(
  (): [string, SettingsSearchEntry][] =>
    Object.entries(getExperimentalSearchEntry()).filter(
      ([key]) => key !== 'sharedCodexServers' || sharedCodexServersSettingAvailable()
    )
)

export function getExperimentalPaneSearchEntries(
  optInOnlyVisibility: OptInOnlyExperimentVisibility
): SettingsSearchEntry[] {
  return [
    ...getAvailableExperimentalSearchEntries().flatMap(([key, entry]) =>
      isOptInOnlyExperimentKey(key) && !optInOnlyVisibility[key] ? [] : [entry]
    ),
    // Index WSL toggles only on Windows desktops that expose them.
    ...(typeof window !== 'undefined' && window.api?.runtimeEnvironments?.wslHosts
      ? [getWslHostsExperimentalSearchEntry()]
      : [])
  ]
}
