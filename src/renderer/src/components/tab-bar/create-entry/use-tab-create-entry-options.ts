import { useMemo } from 'react'
import { recomputeOn } from '@/lib/recompute-on'
import type { TaskFolderMemberCheckout } from '../../../../../shared/project/task-folder/task-folder-types'
import type { SearchEngine } from '../../../../../shared/browser/navigation/browser-url'
import type { RuntimeFileListState } from '../../file-actions/quick-open/quick-open-file-list'
import { dropFileEntriesCoveredByTabResults } from './open-tab-entry-dedupe'
import type { TabEntryOption } from './tab-create-entry-classifier'
import { getTabEntryOptions } from './tab-create-entry-classifier'
import type { TabEntryLocalPlatform } from './tab-create-entry-path-validation'
import { useListedDomainParserReady } from './tab-create-entry-url-classification'

const OPENS_EXISTING: ReadonlySet<TabEntryOption['classification']['kind']> = new Set([
  'empty',
  'existing-file',
  'blocked'
])

type TabSearchResults = Parameters<typeof dropFileEntriesCoveredByTabResults>[1]

export function useTabCreateEntryOptions(args: {
  allowAbsolutePaths: boolean
  fileList: RuntimeFileListState
  hasMatchingMenuOptions: boolean
  opensOnly?: boolean
  localPlatform: TabEntryLocalPlatform | undefined
  query: string
  searchEngine: SearchEngine
  tabResults: TabSearchResults
  taskMembers: readonly TaskFolderMemberCheckout[] | undefined
  worktreePath: string | null
}): readonly TabEntryOption[] {
  const {
    allowAbsolutePaths,
    fileList,
    hasMatchingMenuOptions,
    localPlatform,
    opensOnly = false,
    query,
    searchEngine,
    tabResults,
    taskMembers,
    worktreePath
  } = args
  const listedDomainParserReady = useListedDomainParserReady()
  return useMemo(
    () =>
      recomputeOn([listedDomainParserReady], () => {
        const entryOptions = dropFileEntriesCoveredByTabResults(
          getTabEntryOptions(query, fileList, 4, {
            allowAbsolutePaths,
            hasWorkspace: worktreePath !== null,
            taskMembers,
            localPlatform,
            searchEngine
          }),
          tabResults,
          worktreePath
        )
        if (opensOnly) {
          return entryOptions.filter(({ classification: { kind } }) => OPENS_EXISTING.has(kind))
        }
        // Why: a matched create-menu action should win over a generic new-file fallback.
        return hasMatchingMenuOptions
          ? entryOptions.filter((option) => option.classification.kind !== 'new-file')
          : entryOptions
      }),
    [
      allowAbsolutePaths,
      fileList,
      hasMatchingMenuOptions,
      listedDomainParserReady,
      localPlatform,
      opensOnly,
      query,
      searchEngine,
      tabResults,
      taskMembers,
      worktreePath
    ]
  )
}
