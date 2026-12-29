import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { SettingsSearchEntry } from '../search/settings-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import { getActivityCenterSearchEntry } from '../../activity/settings/activity-center-search-entry'
import { getEphemeralVmsSearchEntry } from '../virtual-machines/recipes/ephemeral-vms-search'
import { isAnimationOffloadSupported } from '@/app-shell/appearance/animation-offload-document'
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

/** Changes how this app's own window is drawn, not a browser's. */
export function animationOffloadSettingAvailable(): boolean {
  return !isWebClientLocation()
}

/** Changes this Mac's own terminals, which a web client does not have. */
export function macTerminalHostIdentitySettingAvailable(): boolean {
  return !isWebClientLocation() && getShortcutPlatform() === 'darwin'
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
        keywords: searchKeywords([
          ['auto.components.settings.experimental.search.0d24759f14', 'experimental'],
          ['auto.components.settings.experimental.search.051203d37c', 'pet'],
          ['auto.components.settings.experimental.search.b54cea709b', 'sidekick'],
          ['auto.components.settings.experimental.search.2a33975d72', 'mascot'],
          ['auto.components.settings.experimental.search.9f5609bfb8', 'overlay'],
          ['auto.components.settings.experimental.search.65df471ab2', 'animated'],
          ['auto.components.settings.experimental.search.791fefc0b0', 'corner'],
          ['auto.components.settings.experimental.search.9af7a518db', 'character']
        ])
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
        keywords: searchKeywords([
          ['auto.components.settings.experimental.search.0d24759f14', 'experimental'],
          ['auto.components.settings.experimental.search.agentDashboard.agent', 'agent'],
          ['auto.components.settings.experimental.search.agentDashboard.dashboard', 'dashboard'],
          ['auto.components.settings.experimental.search.agentDashboard.kanban', 'kanban'],
          ['auto.components.settings.experimental.search.agentDashboard.popout', 'pop-out'],
          ['auto.components.settings.experimental.search.agentDashboard.board', 'board'],
          ['auto.components.settings.experimental.search.agentDashboard.inWindow', 'in-window'],
          ['auto.components.settings.experimental.search.agentDashboard.worktrees', 'worktrees']
        ])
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
        keywords: searchKeywords([
          ['auto.components.settings.experimental.search.0d24759f14', 'experimental'],
          ['auto.components.settings.experimental.search.sharedCodexServers.codex', 'codex'],
          ['auto.components.settings.experimental.search.sharedCodexServers.memory', 'memory']
        ])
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
        keywords: searchKeywords([
          ['auto.components.settings.experimental.search.0d24759f14', 'experimental'],
          ['auto.components.settings.experimental.search.agentHibernation.agent', 'agent'],
          ['auto.components.settings.experimental.search.agentHibernation.agents', 'agents'],
          ['auto.components.settings.experimental.search.agentHibernation.sleep', 'sleep'],
          ['auto.components.settings.experimental.search.agentHibernation.minutes', 'minutes'],
          ['auto.components.settings.experimental.search.agentHibernation.terminal', 'terminal']
        ])
      },
      activityCenter: getActivityCenterSearchEntry(),
      ephemeralVms: getEphemeralVmsSearchEntry(),
      bunAotRuntime: {
        title: translate('settings.experimental.bunAotRuntime.title', 'Bun AOT runtime'),
        description: translate(
          'settings.experimental.bunAotRuntime.description',
          'Download a native runtime for faster startup and lower memory use.'
        ),
        keywords: searchKeywords([
          ['auto.components.settings.experimental.search.0d24759f14', 'experimental'],
          ['settings.experimental.bunAotRuntime.kw.bun', 'bun'],
          ['settings.experimental.bunAotRuntime.kw.aot', 'aot'],
          ['settings.experimental.bunAotRuntime.kw.runtime', 'runtime'],
          ['settings.experimental.bunAotRuntime.kw.memory', 'memory'],
          ['settings.experimental.bunAotRuntime.kw.performance', 'performance'],
          ['settings.experimental.bunAotRuntime.kw.startup', 'startup']
        ])
      },
      animationOffload: {
        title: translate('settings.experimental.animationOffload.title', 'Native animations'),
        description: translate(
          'settings.experimental.animationOffload.description',
          'Uses less CPU and battery for spinners and other loading animations.'
        ),
        keywords: searchKeywords([
          ['auto.components.settings.experimental.search.0d24759f14', 'experimental'],
          ['settings.experimental.animationOffload.kw.spinner', 'spinner'],
          ['settings.experimental.animationOffload.kw.animation', 'animation'],
          ['settings.experimental.animationOffload.kw.battery', 'battery'],
          ['settings.experimental.animationOffload.kw.cpu', 'cpu']
        ])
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
        keywords: searchKeywords([
          ['auto.components.settings.experimental.search.0d24759f14', 'experimental'],
          ['settings.experimental.macTerminalHostIdentity.kw.localNetwork', 'local network'],
          ['settings.experimental.macTerminalHostIdentity.kw.lan', 'lan'],
          ['settings.experimental.macTerminalHostIdentity.kw.noRoute', 'no route to host'],
          ['settings.experimental.macTerminalHostIdentity.kw.terminal', 'terminal']
        ])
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
        keywords: searchKeywords([
          ['auto.components.settings.experimental.search.0d24759f14', 'experimental'],
          ['settings.experimental.slackQuestionCards.kw.slack', 'slack'],
          ['settings.experimental.slackQuestionCards.kw.question', 'question'],
          ['settings.experimental.slackQuestionCards.kw.cards', 'cards'],
          ['settings.experimental.slackQuestionCards.kw.bots', 'bots'],
          ['settings.experimental.slackQuestionCards.kw.items', 'items']
        ])
      },
      shallowCloneRepack: {
        title: translate(
          'settings.experimental.shallowCloneRepack.title',
          'Tidy Git storage in shallow clones'
        ),
        description: translate(
          'settings.experimental.shallowCloneRepack.description',
          'Combine Git’s pack files when a clone with partial history collects too many, so Git stays fast. Orca already does this for full clones. Needs Git 2.56 or later.'
        ),
        keywords: searchKeywords([
          ['auto.components.settings.experimental.search.0d24759f14', 'experimental'],
          ['settings.experimental.shallowCloneRepack.kw.git', 'git'],
          ['settings.experimental.shallowCloneRepack.kw.repack', 'repack'],
          ['settings.experimental.shallowCloneRepack.kw.maintenance', 'maintenance'],
          ['settings.experimental.shallowCloneRepack.kw.disk', 'disk']
        ])
      },
      unifiedSidebar: {
        title: translate('settings.experimental.unifiedSidebar.title', 'Unified sidebar'),
        description: translate(
          'settings.experimental.unifiedSidebar.description',
          'Threads and workspaces share one sidebar list, and New opens a start page instead of the create dialog. Replaces the Threads section. Thread history stays on this computer.'
        ),
        keywords: searchKeywords([
          ['auto.components.settings.experimental.search.0d24759f14', 'experimental'],
          ['settings.experimental.unifiedSidebar.kw.sidebar', 'sidebar'],
          ['settings.experimental.unifiedSidebar.kw.threads', 'threads'],
          ['settings.experimental.unifiedSidebar.kw.workspaces', 'workspaces'],
          ['settings.experimental.unifiedSidebar.kw.projects', 'projects'],
          ['settings.experimental.unifiedSidebar.kw.archive', 'archive'],
          ['settings.unifiedSidebar.newChatsStartIn', 'New chats start in']
        ])
      },
      newAgentLoader: {
        title: translate('settings.experimental.newAgentLoader.title', 'New agent loader'),
        description: translate(
          'settings.experimental.newAgentLoader.description',
          'Show moving dots instead of a spinning ring while an agent works.'
        ),
        keywords: searchKeywords([
          ['auto.components.settings.experimental.search.0d24759f14', 'experimental'],
          ['settings.experimental.newAgentLoader.kw.loader', 'loader'],
          ['settings.experimental.newAgentLoader.kw.spinner', 'spinner'],
          ['settings.experimental.newAgentLoader.kw.animation', 'animation'],
          ['settings.experimental.newAgentLoader.kw.working', 'working']
        ])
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
    (isOptInOnlyExperimentKey(key) && !optInOnlyVisibility[key]) ||
    // Not in the cached list above, as it's only known once the main process has answered.
    (key === 'animationOffload' && !isAnimationOffloadSupported())
      ? []
      : [entry]
  )
}
