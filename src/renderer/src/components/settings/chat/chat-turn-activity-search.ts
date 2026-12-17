import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import type { Translate } from '@/i18n/use-translate'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { SettingsSearchEntry } from '../search/settings-search'
import { NATIVE_CHAT_TURN_DIFF_SETTING_SECTION_ID } from './native-chat-turn-diff-setting-target'
import { NATIVE_CHAT_OPENED_PULL_REQUESTS_SETTING_SECTION_ID } from './native-chat-opened-pull-requests-setting-target'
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
        keywords: [
          ...translateSearchKeyword(
            'components.settings.nativeChat.turnDiffsSearchChangedFiles',
            'changed files'
          ),
          ...translateSearchKeyword('components.settings.nativeChat.turnDiffsSearchEdits', 'edits')
        ]
      },
      artifacts: {
        targetSectionId: 'chat-turn-artifacts',
        title: translate('components.settings.nativeChat.artifactsTitle', 'Detect generated files'),
        description: translate(
          'components.settings.nativeChat.artifactsCopy',
          'Include images, documents and archives in File changes per turn. Detection uses Git status and file metadata during live turns and may include changes from other apps.'
        )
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
        keywords: [
          ...translateSearchKeyword(
            'components.settings.nativeChat.openedPullRequestsSearchPr',
            'PR'
          ),
          ...translateSearchKeyword(
            'components.settings.nativeChat.openedPullRequestsSearchCard',
            'pull request card'
          )
        ]
      },
      ciResultLines: {
        targetSectionId: NATIVE_CHAT_CI_RESULT_LINES_SETTING_SECTION_ID,
        title: translate('components.settings.nativeChat.ciResultLinesTitle', 'CI results'),
        description: translate(
          'components.settings.nativeChat.ciResultLinesCopy',
          'Show CI results for pull requests the agent opened or pushed to.'
        ),
        keywords: [
          ...translateSearchKeyword(
            'components.settings.nativeChat.ciResultLinesSearchChecks',
            'checks'
          ),
          ...translateSearchKeyword('components.settings.nativeChat.ciResultLinesSearchPr', 'PR')
        ]
      }
    }) satisfies Record<string, SettingsSearchEntry>
)

export function getChatTurnActivitySearchEntries(t?: Translate): SettingsSearchEntry[] {
  return [
    { title: getChatTurnActivityTitle(t) },
    ...Object.values(getChatTurnActivityEntriesByKey())
  ]
}
