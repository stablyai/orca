// @protected-copy scope=file
import { translate } from '@/i18n/i18n'
import { useState } from 'react'
import type { TaskPageGroups } from '../../task-page-groups'
import { TaskPageSavedQueryFilters } from '@/components/task-page/saved-filters/TaskPageSavedQueryFilters'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { scopeGitHubTaskSearch } from '../../../../../../shared/work-items/task-github-search'
import {
  MAX_GITHUB_SAVED_FILTER_NAME_LENGTH,
  MAX_GITHUB_SAVED_FILTER_QUERY_LENGTH,
  MAX_GITHUB_SAVED_FILTERS,
  normalizeGitHubSavedFilters,
  removeGitHubSavedFilter,
  replaceGitHubSavedFilter,
  upsertGitHubSavedFilter,
  type GitHubSavedFilter
} from '../../../../../../shared/work-items/github-saved-filters'

const GITHUB_SAVED_FILTER_LIMITS = {
  maxFilters: MAX_GITHUB_SAVED_FILTERS,
  maxNameLength: MAX_GITHUB_SAVED_FILTER_NAME_LENGTH,
  maxQueryChars: MAX_GITHUB_SAVED_FILTER_QUERY_LENGTH
}

type SavedFiltersMutation = (current: GitHubSavedFilter[]) => GitHubSavedFilter[]

/** Returns an error message, or null once the settings write is acknowledged. */
async function persistGitHubSavedFilters(
  mutate: SavedFiltersMutation,
  fallbackError: string
): Promise<string | null> {
  // Why the store read: settings may have changed from another window since the last render.
  const { settings, updateSettingsOrThrow } = useAppStore.getState()
  try {
    const expectedGitHubSavedFilters = normalizeGitHubSavedFilters(settings?.githubSavedFilters)
    const update = {
      githubSavedFilters: mutate(expectedGitHubSavedFilters),
      expectedGitHubSavedFilters
    }
    await updateSettingsOrThrow(update)
    return null
  } catch (err) {
    if (err instanceof Error && err.message.includes('github_saved_filters_changed')) {
      return translate(
        'github.savedFilters.changed',
        'The saved filters changed. Check the list and try again.'
      )
    }
    return err instanceof Error && err.message ? err.message : fallbackError
  }
}

export function TaskPageGitHubSavedFilters({
  groups
}: {
  groups: Pick<TaskPageGroups, 'githubSearch' | 'githubMutations' | 'githubSearchActions'>
}): React.JSX.Element {
  const t = useTranslate()
  const storedFilters = useAppStoreKey('settings', (settings) => settings?.githubSavedFilters)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const { appliedTaskSearch, taskSearchInput } = groups.githubSearch
  const { activeGithubTaskKind } = groups.githubMutations
  const { applyGithubTaskQuery } = groups.githubSearchActions
  const filters = normalizeGitHubSavedFilters(storedFilters)
  // Why scoped: a saved query without is:pr/is:issue should reopen the tab it was saved from.
  const currentQuery = scopeGitHubTaskSearch(taskSearchInput, activeGithubTaskKind)
  const activeFilterId =
    filters.find(
      (filter) => scopeGitHubTaskSearch(filter.query, activeGithubTaskKind) === appliedTaskSearch
    )?.id ?? null

  const saveFilters = async (mutate: SavedFiltersMutation): Promise<void> => {
    setPending(true)
    const failure = await persistGitHubSavedFilters(
      mutate,
      t('github.savedFilters.saveFailed', 'Could not save GitHub filters.')
    )
    setPending(false)
    setError(failure)
    if (failure) {
      // Why rethrow: the dialog stays open with the draft when the save is rejected.
      throw new Error(failure)
    }
  }

  return (
    <TaskPageSavedQueryFilters
      filters={filters}
      activeFilterId={activeFilterId}
      currentQuery={currentQuery}
      limits={GITHUB_SAVED_FILTER_LIMITS}
      fieldIdPrefix="github"
      editStoredQuery
      disabled={pending}
      error={error}
      copy={{
        createTitle: t('github.savedFilters.createTitle', 'Save GitHub filter'),
        editTitle: t('github.savedFilters.editTitle', 'Edit GitHub filter'),
        description: t(
          'github.savedFilters.description',
          'Give this GitHub search query a name for quick access.'
        ),
        queryLabel: t('github.savedFilters.queryLabel', 'Query'),
        queryTooLong: t('github.savedFilters.queryTooLong', 'Shorten the search query.')
      }}
      onApply={async (filter) => applyGithubTaskQuery(filter.query)}
      onCreate={(filter) =>
        saveFilters((current) =>
          upsertGitHubSavedFilter(current, { ...filter, id: createNonSecureContextUuid() })
        )
      }
      // Why the original: the list may have changed since the dialog opened, so check the copy it edits.
      onUpdate={(_id, filter, original) =>
        saveFilters((current) => replaceGitHubSavedFilter(current, original, filter))
      }
      onDelete={(_id, original) =>
        saveFilters((current) => removeGitHubSavedFilter(current, original))
      }
    />
  )
}
