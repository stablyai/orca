import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { SettingsSearchEntry } from '../search/settings-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { getAppRailSearchEntry } from '../../app-rail/app-rail-search-entry'
import { getActivityCenterSearchEntry } from '../../activity/settings/activity-center-search-entry'
import { getEphemeralVmsSearchEntry } from '../virtual-machines/recipes/ephemeral-vms-search'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'

/** Only a desktop's own chats read the switch: a web client's chats run on a host the switch
 *  never reaches. */
export function sharedCodexServersSettingAvailable(): boolean {
  return !isWebClientLocation()
}

/** The dock sits on the desktop the app runs on; a web client's browser has none to put it on. */
export function botDockSettingAvailable(): boolean {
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
      botDock: {
        title: translate('components.botDock.setting.title', 'Bot Dock'),
        description: translate(
          'components.botDock.setting.description',
          'Bots at the edge of the screen, above other apps.'
        ),
        keywords: [
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.0d24759f14',
            'experimental'
          ),
          ...translateSearchKeyword('components.botDock.search.bots', 'bots'),
          ...translateSearchKeyword('components.botDock.search.dock', 'dock'),
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.9f5609bfb8',
            'overlay'
          ),
          ...translateSearchKeyword('components.botDock.search.alwaysOnTop', 'always on top'),
          ...translateSearchKeyword('components.botDock.search.desktop', 'desktop')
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
      appRail: getAppRailSearchEntry(),
      activityCenter: getActivityCenterSearchEntry(),
      ephemeralVms: getEphemeralVmsSearchEntry(),
      bunAotRuntime: {
        title: translate('settings.experimental.bunAotRuntime.title', 'Bun AOT runtime'),
        description: translate(
          'settings.experimental.bunAotRuntime.description',
          'Downloads a native ahead-of-time compiled runtime on demand for background helpers (daemon, scanner, backend) to cut memory and startup time.'
        ),
        keywords: [
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.0d24759f14',
            'experimental'
          ),
          ...translateSearchKeyword('settings.experimental.bunAotRuntime.kw.bun', 'bun'),
          ...translateSearchKeyword('settings.experimental.bunAotRuntime.kw.aot', 'aot'),
          ...translateSearchKeyword('settings.experimental.bunAotRuntime.kw.runtime', 'runtime'),
          ...translateSearchKeyword('settings.experimental.bunAotRuntime.kw.memory', 'memory'),
          ...translateSearchKeyword(
            'settings.experimental.bunAotRuntime.kw.performance',
            'performance'
          ),
          ...translateSearchKeyword('settings.experimental.bunAotRuntime.kw.startup', 'startup')
        ]
      }
    }) satisfies Record<string, SettingsSearchEntry>
)

/** Experiments new users no longer see. Their rows and search entries stay only for people who
 *  already turned them on, so nobody loses a feature they use. */
export type OptInOnlyExperimentKey = 'agentDashboard'

export type OptInOnlyExperimentVisibility = Record<OptInOnlyExperimentKey, boolean>

export function getOptInOnlyExperimentVisibility(
  settings:
    | Partial<
        Pick<
          GlobalSettings,
          'experimentalAgentDashboardPopout' | 'experimentalAgentDashboardEverEnabled'
        >
      >
    | null
    | undefined
): OptInOnlyExperimentVisibility {
  return {
    agentDashboard:
      settings?.experimentalAgentDashboardPopout === true ||
      settings?.experimentalAgentDashboardEverEnabled === true
  }
}

function isOptInOnlyExperimentKey(key: string): key is OptInOnlyExperimentKey {
  return key === 'agentDashboard'
}

const getAvailableExperimentalSearchEntries = createLocalizedCatalog(
  (): [string, SettingsSearchEntry][] =>
    Object.entries(getExperimentalSearchEntry()).filter(
      ([key]) =>
        (key !== 'sharedCodexServers' || sharedCodexServersSettingAvailable()) &&
        (key !== 'botDock' || botDockSettingAvailable())
    )
)

export function getExperimentalPaneSearchEntries(
  optInOnlyVisibility: OptInOnlyExperimentVisibility
): SettingsSearchEntry[] {
  return getAvailableExperimentalSearchEntries().flatMap(([key, entry]) =>
    isOptInOnlyExperimentKey(key) && !optInOnlyVisibility[key] ? [] : [entry]
  )
}
