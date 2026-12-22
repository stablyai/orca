// @protected-copy: rule names here are reused in delete confirmations and must not be reworded by a language pack.
import { useSyncExternalStore } from 'react'
import { subscribeTranslationResourceVersion } from '@/i18n/translation-resource-version'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { WORKSPACE_ARCHIVE_SUPPORTED } from '../../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { SettingsSearchEntry } from '../search/settings-search'
import { translateSearchKeyword } from '../search/settings-search-keywords'

function cleanupKeywords(): string[] {
  return [
    ...translateSearchKeyword('components.settings.workspaceCleanup.search.cleanup', 'cleanup'),
    ...translateSearchKeyword('components.settings.workspaceCleanup.search.cleanUp', 'clean up'),
    ...translateSearchKeyword('components.settings.workspaceCleanup.search.delete', 'delete')
  ]
}

/** One entry per searchable row; each row's SearchableSetting uses the same title. */
export const getWorkspaceCleanupSettingsSearchParts = createLocalizedCatalog(
  () =>
    ({
      review: {
        title: translate('components.settings.workspaceCleanup.manual.review', 'Review workspaces'),
        description: translate(
          'components.settings.workspaceCleanup.manual.description',
          'See every workspace and choose which to delete.'
        ),
        keywords: [
          ...cleanupKeywords(),
          ...translateSearchKeyword('components.settings.workspaceCleanup.search.manual', 'manual')
        ]
      },
      // The Automatic cleanup heading, shown whether rules are off, on or running.
      master: {
        title: translate(
          'components.settings.workspaceCleanup.automatic.masterTitle',
          'Automatic Orca cleanup'
        ),
        description: translate(
          'components.settings.workspaceCleanup.automatic.masterDescription',
          'Automatically remove merged, unchanged, and 7-day inactive workspaces, finished bots and workers, and disposable app caches. Uncommitted work and unmerged branches are always kept.'
        ),
        keywords: cleanupKeywords()
      },
      status: {
        title: translate(
          'components.settings.workspaceCleanup.automatic.title',
          'Automatic cleanup'
        ),
        description: translate(
          'components.settings.workspaceCleanup.search.automaticDescription',
          'Check cleanup status, see the next run or run the rules now.'
        ),
        keywords: [
          ...translateSearchKeyword(
            'components.settings.workspaceCleanup.search.runRulesNow',
            'run rules now'
          ),
          ...translateSearchKeyword(
            'components.settings.workspaceCleanup.search.cleanUpNow',
            'clean up now'
          ),
          ...translateSearchKeyword(
            'components.settings.workspaceCleanup.search.automatic',
            'automatic'
          ),
          ...translateSearchKeyword(
            'components.settings.workspaceCleanup.search.schedule',
            'schedule'
          )
        ]
      },
      botWorkspaces: {
        title: translate(
          'components.settings.workspaceCleanup.rules.botWorkspaces',
          'Delete finished bot workspaces'
        ),
        description: translate(
          'components.settings.workspaceCleanup.rules.botWorkspacesDescription',
          'Delete after the bot’s work lands or after 7 idle days. Keep workspaces with uncommitted changes and retain unmerged branches.'
        ),
        keywords: [
          ...cleanupKeywords(),
          ...translateSearchKeyword('components.settings.workspaceCleanup.search.bots', 'bots')
        ]
      },
      merged: {
        title: translate(
          'components.settings.workspaceCleanup.rules.merged',
          'Delete merged workspaces'
        ),
        description: translate(
          'components.settings.workspaceCleanup.rules.mergedDescription',
          'All changes are in a merged pull request or reached the base branch via squash or rebase.'
        ),
        keywords: [
          ...cleanupKeywords(),
          ...translateSearchKeyword('components.settings.workspaceCleanup.search.pullRequest', 'PR')
        ]
      },
      unchanged: {
        title: translate(
          'components.settings.workspaceCleanup.rules.unchanged',
          'Delete unchanged workspaces'
        ),
        description: translate(
          'components.settings.workspaceCleanup.rules.unchangedDescription',
          'No edits or commits ahead of the base branch. Includes fast-forwards without a PR.'
        ),
        keywords: [
          ...cleanupKeywords(),
          ...translateSearchKeyword(
            'components.settings.workspaceCleanup.search.defaultBranch',
            'default branch'
          )
        ]
      },
      inactive: {
        // Until archiving exists the rule deletes, so it says so.
        title: WORKSPACE_ARCHIVE_SUPPORTED
          ? translate(
              'components.settings.workspaceCleanup.rules.inactiveCleanUp',
              'Clean up inactive workspaces'
            )
          : translate(
              'components.settings.workspaceCleanup.rules.inactive',
              'Delete inactive workspaces'
            ),
        description: translate(
          'components.settings.workspaceCleanup.search.inactiveDescription',
          'No activity for a number of days.'
        ),
        keywords: [
          ...cleanupKeywords(),
          ...translateSearchKeyword('components.settings.workspaceCleanup.search.stale', 'stale'),
          ...translateSearchKeyword('components.settings.workspaceCleanup.search.days', 'days')
        ]
      },
      automationRuns: {
        title: translate(
          'components.settings.workspaceCleanup.rules.automationRuns',
          'Delete finished automation workspaces'
        ),
        description: translate(
          'components.settings.workspaceCleanup.rules.automationRunsDescription',
          'Delete once the automation finishes.'
        ),
        keywords: [
          ...translateSearchKeyword(
            'components.settings.workspaceCleanup.search.automations',
            'automations'
          )
        ]
      },
      orchestrationWorkers: {
        title: translate(
          'components.settings.workspaceCleanup.rules.orchestrationWorkers',
          'Delete released worker workspaces'
        ),
        description: translate(
          'components.settings.workspaceCleanup.rules.orchestrationWorkersDescription',
          'Delete once the orchestration coordinator releases the worker.'
        ),
        keywords: [
          ...translateSearchKeyword(
            'components.settings.workspaceCleanup.search.orchestration',
            'orchestration'
          )
        ]
      },
      keepIgnoredFiles: {
        title: translate(
          'components.settings.workspaceCleanup.protection.keepIgnoredFiles',
          'Keep workspaces with ignored files'
        ),
        description: translate(
          'components.settings.workspaceCleanup.protection.keepIgnoredFilesDescription',
          'Doesn’t protect finished bot workspaces, node_modules or build output. Deleted .env and local config files can’t be recovered.'
        ),
        keywords: [
          ...translateSearchKeyword(
            'components.settings.workspaceCleanup.search.protection',
            'protection'
          ),
          ...translateSearchKeyword('components.settings.workspaceCleanup.search.envFile', '.env', {
            englishOnly: true
          })
        ]
      },
      activity: {
        title: translate('components.settings.workspaceCleanup.activity.title', 'Activity'),
        description: translate(
          'components.settings.workspaceCleanup.search.activityDescription',
          'What each cleanup run removed and kept.'
        ),
        keywords: [
          ...translateSearchKeyword(
            'components.settings.workspaceCleanup.activity.title',
            'Activity',
            { englishOnly: true }
          ),
          ...translateSearchKeyword(
            'components.settings.workspaceCleanup.search.history',
            'history'
          ),
          ...translateSearchKeyword('components.settings.workspaceCleanup.search.runs', 'runs')
        ]
      }
    }) satisfies Record<string, SettingsSearchEntry>
)

// The catalog's cached result changes with the language, even for rows React memoizes.
export function useWorkspaceCleanupSettingsSearchParts(): ReturnType<
  typeof getWorkspaceCleanupSettingsSearchParts
> {
  return useSyncExternalStore(
    subscribeTranslationResourceVersion,
    getWorkspaceCleanupSettingsSearchParts,
    getWorkspaceCleanupSettingsSearchParts
  )
}

export function getWorkspaceCleanupSettingsSearchEntries(): SettingsSearchEntry[] {
  return Object.values(getWorkspaceCleanupSettingsSearchParts())
}
