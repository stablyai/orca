import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import type { Translate } from '@/i18n/use-translate'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { SettingsSearchEntry } from '../search/settings-search'
import { NATIVE_CHAT_TURN_DIFF_SETTING_SECTION_ID } from './native-chat-turn-diff-setting-target'
import { NATIVE_CHAT_OPENED_PULL_REQUESTS_SETTING_SECTION_ID } from './native-chat-opened-pull-requests-setting-target'
import { NATIVE_CHAT_MCP_APPS_SETTING_SECTION_ID } from './native-chat-mcp-apps-setting-target'
import { NATIVE_CHAT_CI_RESULT_LINES_SETTING_SECTION_ID } from './native-chat-ci-result-lines-setting-target'

export const getChatTurnActivityTitle = (t: Translate = translate): string =>
  t('components.settings.nativeChat.turnActivityTitle', 'Turn activity')

export const getChatTurnActivityEntriesByKey = createLocalizedCatalog(
  () =>
    ({
      turnDiffs: {
        targetSectionId: NATIVE_CHAT_TURN_DIFF_SETTING_SECTION_ID,
        title: translate('components.settings.nativeChat.turnDiffsTitle', 'File changes per turn'),
        description: translate(
          'components.settings.nativeChat.turnDiffsCopy',
          'List changed files and line counts below each reply.'
        ),
        keywords: searchKeywords([
          ['components.settings.nativeChat.turnDiffsSearchChangedFiles', 'changed files'],
          ['components.settings.nativeChat.turnDiffsSearchEdits', 'edits']
        ])
      },
      openedPullRequests: {
        targetSectionId: NATIVE_CHAT_OPENED_PULL_REQUESTS_SETTING_SECTION_ID,
        title: translate(
          'components.settings.nativeChat.openedPullRequestsTitle',
          'Opened pull requests'
        ),
        description: translate(
          'components.settings.nativeChat.openedPullRequestsCopy',
          'List pull requests opened each turn with titles and line counts.'
        ),
        keywords: searchKeywords([
          ['components.settings.nativeChat.openedPullRequestsSearchPr', 'PR'],
          ['components.settings.nativeChat.openedPullRequestsSearchCard', 'pull request card']
        ])
      },
      ciResultLines: {
        targetSectionId: NATIVE_CHAT_CI_RESULT_LINES_SETTING_SECTION_ID,
        title: translate('components.settings.nativeChat.ciResultLinesTitle', 'CI results'),
        description: translate(
          'components.settings.nativeChat.ciResultLinesCopy',
          'Show CI results for pull requests the agent opened or pushed to.'
        ),
        keywords: searchKeywords([
          ['components.settings.nativeChat.ciResultLinesSearchChecks', 'checks'],
          ['components.settings.nativeChat.ciResultLinesSearchPr', 'PR']
        ])
      },
      mcpApps: {
        targetSectionId: NATIVE_CHAT_MCP_APPS_SETTING_SECTION_ID,
        title: translate('components.settings.nativeChat.mcpAppsTitle', 'Tool apps'),
        description: translate(
          'components.settings.nativeChat.mcpAppsCopy',
          'Open the interactive apps some tools return. When off, choose Show app on a tool call to open one.'
        ),
        keywords: searchKeywords([
          ['components.settings.nativeChat.mcpAppsSearchMcp', 'MCP Apps'],
          ['components.settings.nativeChat.mcpAppsSearchCard', 'app card']
        ])
      }
    }) satisfies Record<string, SettingsSearchEntry>
)

export function getChatTurnActivitySearchEntries(t?: Translate): SettingsSearchEntry[] {
  return [
    { title: getChatTurnActivityTitle(t) },
    ...Object.values(getChatTurnActivityEntriesByKey())
  ]
}
