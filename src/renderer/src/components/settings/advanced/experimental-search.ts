import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { SettingsSearchEntry } from '../search/settings-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { getActivityCenterSearchEntry } from '../../activity/settings/activity-center-search-entry'
import { getEphemeralVmsSearchEntry } from '../virtual-machines/recipes/ephemeral-vms-search'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'

/** Only a desktop's own chats read the switch: a web client's chats run on a host the switch
 *  never reaches. */
export function sharedCodexServersSettingAvailable(): boolean {
  return !isWebClientLocation()
}

/** Desktop-only: web clients lack the native preload runtime bridge. */
export function bunAotRuntimeSettingAvailable(): boolean {
  return !isWebClientLocation()
}

/** Changes this Mac's own terminals, which a web client does not have. */
export function macTerminalHostIdentitySettingAvailable(): boolean {
  return !isWebClientLocation() && getShortcutPlatform() === 'darwin'
}

export const getExperimentalSearchEntry = createLocalizedCatalog(
  () =>
    ({
      jiraOAuth: {
        title: translate('settings.experimental.jiraOAuth.title', 'Jira OAuth'),
        description: translate(
          'settings.experimental.jiraOAuth.description',
          'Allow Atlassian sign-in for Jira Cloud in configured development builds.'
        ),
        targetSectionId: 'experimental-jira-oauth'
      },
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
          'Track agents across worktrees on a board or in a separate window.'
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
      sharedCodexServers: {
        title: translate(
          'auto.components.settings.experimental.search.sharedCodexServers.title',
          'Shared Codex servers'
        ),
        description: translate(
          'auto.components.settings.experimental.search.sharedCodexServers.description',
          'Run Codex chats with matching settings in one process.'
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
          'Put idle agents to sleep'
        ),
        description: translate(
          'auto.components.settings.experimental.search.agentHibernation.description',
          'Stop idle background agent terminals. Supported sessions resume when reopened. Manually started agents may use current defaults.'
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
      activityCenter: getActivityCenterSearchEntry(),
      ephemeralVms: getEphemeralVmsSearchEntry(),
      bunAotRuntime: {
        title: translate('settings.experimental.bunAotRuntime.title', 'Bun AOT runtime'),
        description: translate(
          'settings.experimental.bunAotRuntime.description',
          'Download a native runtime for faster startup and lower memory use.'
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
      },
      macTerminalHostIdentity: {
        title: translate(
          'settings.experimental.macTerminalHostIdentity.title',
          'Keep local network access in terminals'
        ),
        description: translate(
          'settings.experimental.macTerminalHostIdentity.description',
          'Stops terminals on this Mac from losing your local network after an Orca update or crash.'
        ),
        keywords: [
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.0d24759f14',
            'experimental'
          ),
          ...translateSearchKeyword(
            'settings.experimental.macTerminalHostIdentity.kw.localNetwork',
            'local network'
          ),
          ...translateSearchKeyword('settings.experimental.macTerminalHostIdentity.kw.lan', 'lan'),
          ...translateSearchKeyword(
            'settings.experimental.macTerminalHostIdentity.kw.noRoute',
            'no route to host'
          ),
          ...translateSearchKeyword(
            'settings.experimental.macTerminalHostIdentity.kw.terminal',
            'terminal'
          )
        ]
      },
      slackQuestionCards: {
        title: translate(
          'settings.experimental.slackQuestionCards.title',
          'Slack question cards for Bots'
        ),
        description: translate(
          'settings.experimental.slackQuestionCards.description',
          'Bots ask in Slack with a card when an item needs your answer.'
        ),
        keywords: [
          ...translateSearchKeyword(
            'auto.components.settings.experimental.search.0d24759f14',
            'experimental'
          ),
          ...translateSearchKeyword('settings.experimental.slackQuestionCards.kw.slack', 'slack'),
          ...translateSearchKeyword(
            'settings.experimental.slackQuestionCards.kw.question',
            'question'
          ),
          ...translateSearchKeyword('settings.experimental.slackQuestionCards.kw.cards', 'cards'),
          ...translateSearchKeyword('settings.experimental.slackQuestionCards.kw.bots', 'bots'),
          ...translateSearchKeyword('settings.experimental.slackQuestionCards.kw.items', 'items')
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
        (key !== 'bunAotRuntime' || bunAotRuntimeSettingAvailable()) &&
        (key !== 'macTerminalHostIdentity' || macTerminalHostIdentitySettingAvailable())
    )
)

export function getExperimentalPaneSearchEntries(
  optInOnlyVisibility: OptInOnlyExperimentVisibility
): SettingsSearchEntry[] {
  return getAvailableExperimentalSearchEntries().flatMap(([key, entry]) =>
    isOptInOnlyExperimentKey(key) && !optInOnlyVisibility[key] ? [] : [entry]
  )
}
