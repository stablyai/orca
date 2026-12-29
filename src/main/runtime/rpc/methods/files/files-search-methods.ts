import { defineMethod } from '../../core'
import { MEMBER_SCOPED } from '../../callers/rpc-method-callers'
import { BOT_FOLDER_READ } from './files-bot-folder-read'
import { FileSearch } from '#shared/rpc-contract/filesystem/files-params'
import { limitSearchResultToContentBudget } from '#shared/file-search/search-result-transport-budget'
import { remoteFileContentBudget } from './files-remote-content-budget'
import { claimMobileFileSearch } from './files-mobile-search-supersession'

export const FILE_SEARCH_METHODS = [
  defineMethod({
    name: 'files.search',
    ...BOT_FOLDER_READ,
    // Files explorer search inside file contents; the host trims the reply to the phone's content budget.
    callers: {
      phone: 'execution-host',
      phoneTaskFiles: true,
      teammate: MEMBER_SCOPED
    },
    params: FileSearch,
    handler: async (
      params,
      { runtime, clientKind, requestId, signal, pairedDeviceId, clientId }
    ) => {
      const phoneSearch =
        clientKind === 'mobile' ? claimMobileFileSearch(pairedDeviceId ?? clientId, signal) : null
      try {
        return limitSearchResultToContentBudget(
          await runtime.searchRuntimeFiles(
            params.worktree,
            {
              query: params.query,
              caseSensitive: params.caseSensitive,
              wholeWord: params.wholeWord,
              useRegex: params.useRegex,
              includePattern: params.includePattern,
              excludePattern: params.excludePattern,
              includeSkipsIgnored: params.includeSkipsIgnored,
              maxResults: params.maxResults
            },
            { signal: phoneSearch?.signal ?? signal }
          ),
          remoteFileContentBudget(clientKind, requestId)
        )
      } finally {
        phoneSearch?.release()
      }
    }
  })
]
