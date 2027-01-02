import type { SmartWorkspaceGiteaItem } from '#shared/gitea/gitea-workspace-source-item'
import { useEffect, useMemo } from 'react'
import { CaseSensitive, LoaderCircle, Search } from 'lucide-react'
import { findGitHubIssueOrPRLinkInText } from '#shared/github/repositories/links'
import { parseGitLabIssueOrMRLink } from '#shared/new-workspace/gitlab-links'
import {
  isSmartWorkspaceLinearIssueIntentMatch,
  parseBoundedSmartWorkspaceLinearIssueInput,
  parseBoundedSmartWorkspaceLinearIssueUrlIntent,
  prioritizeSmartWorkspaceLinearIssueResults
} from '#shared/new-workspace/smart-workspace-linear-intent'
import { resolveSmartWorkspaceCommandValue } from '#shared/new-workspace/smart-workspace-command-value'
import {
  buildSmartWorkspaceSourceRows,
  getVisibleBranchResults,
  getVisibleHeldProviderResults,
  toGitHubSourceRow,
  isBlockingTaskUrlResolution
} from '#shared/new-workspace/smart-workspace-source-results'
import { isSmartWorkspaceSourceQueryWithinLimit } from '#shared/new-workspace/smart-workspace-source-query'
import {
  RESULT_LIMIT,
  type RowEntry
} from '@/lib/workspace/creation/smart-workspace-name-field-model'
import type { useWorkItemSourceFoundation } from './use-work-item-source-foundation'

type Foundation = ReturnType<typeof useWorkItemSourceFoundation>
const NO_GITEA_ITEMS: SmartWorkspaceGiteaItem[] = []

function isTypedTextSourceRow(row: RowEntry): boolean {
  return row.kind === 'use-name' || row.kind === 'create-branch'
}

export function useWorkItemSourcePresentation(
  foundation: Foundation,
  options?: {
    excludedBranchNames?: ReadonlySet<string>
    linearUrlIntent?: ReturnType<typeof parseBoundedSmartWorkspaceLinearIssueUrlIntent>
    linearUrlIntentOwnsInput?: boolean
    linearQuery?: string
    gitea?: { items: SmartWorkspaceGiteaItem[]; loading: boolean }
  }
) {
  const excludedBranchNames = options?.excludedBranchNames
  const {
    jiraSource,
    branches,
    mode,
    githubNumberChoice,
    branchResultsSource,
    selectedRepo,
    value,
    githubItems,
    githubItemType,
    debouncedQuery,
    gitlabSourceAvailable,
    gitlabItems,
    jiraIssues,
    linearAvailable,
    linearStatusChecked,
    linearIssues,
    commandValue,
    setCommandValue,
    githubLoading,
    gitlabLoading,
    branchesLoading,
    linearLoading,
    jiraLoading,
    linearUrlLoadingFeedbackQuery,
    settledLinearUrlQuery
  } = foundation
  const giteaItems = options?.gitea?.items ?? NO_GITEA_ITEMS
  const giteaLoading = options?.gitea?.loading ?? false
  const linearUrlIntent =
    options?.linearUrlIntent ?? parseBoundedSmartWorkspaceLinearIssueUrlIntent(value)
  const linearUrlIntentOwnsInput =
    options?.linearUrlIntentOwnsInput ??
    (linearUrlIntent !== null && (mode === 'smart' || mode === 'linear'))
  const linearQuery = options?.linearQuery ?? (linearUrlIntentOwnsInput ? value : debouncedQuery)
  const linearUrlLookupFailed =
    linearUrlIntentOwnsInput &&
    linearAvailable &&
    settledLinearUrlQuery === linearQuery.trim() &&
    !linearLoading &&
    linearIssues.length === 0
  const gitlabUrlIntent = useMemo(
    () =>
      isSmartWorkspaceSourceQueryWithinLimit(value) && (mode === 'smart' || mode === 'gitlab')
        ? parseGitLabIssueOrMRLink(value)
        : null,
    [mode, value]
  )
  // A Linear or GitLab link that takes the whole input wins over a GitHub link after it.
  const otherLinkOwnsInput = linearUrlIntentOwnsInput || gitlabUrlIntent !== null
  const githubUrlIntent = useMemo(
    () =>
      isSmartWorkspaceSourceQueryWithinLimit(value) &&
      !otherLinkOwnsInput &&
      (mode === 'smart' || mode === 'github')
        ? findGitHubIssueOrPRLinkInText(value)
        : null,
    [mode, otherLinkOwnsInput, value]
  )
  const rows = useMemo<RowEntry[]>(() => {
    if (githubNumberChoice) {
      return githubNumberChoice.items.map(toGitHubSourceRow)
    }
    if (jiraSource.intent && jiraSource.accountChoices.length > 0) {
      return jiraSource.accountChoices.map((site) => ({
        kind: 'jira-account' as const,
        value: `jira-account-${site.id}`,
        site
      }))
    }
    const results = buildSmartWorkspaceSourceRows({
      branches: getVisibleBranchResults({
        branches,
        mode,
        resultRepoId: branchResultsSource?.repoId ?? null,
        resultQuery: branchResultsSource?.query ?? null,
        selectedRepoId: selectedRepo?.id ?? null,
        value
      }),
      excludedBranchNames,
      githubItems: getVisibleHeldProviderResults({
        items: githubItemType
          ? githubItems.filter(({ type }) => type === githubItemType)
          : githubItems,
        value,
        debouncedQuery
      }),
      gitlabAvailable: gitlabSourceAvailable,
      gitlabItems: getVisibleHeldProviderResults({
        items: gitlabItems,
        value,
        debouncedQuery
      }),
      giteaItems: getVisibleHeldProviderResults({ items: giteaItems, value, debouncedQuery }),
      jiraIntent: jiraSource.intent,
      jiraIssue: jiraSource.issue,
      jiraIssues: getVisibleHeldProviderResults({
        items: jiraIssues,
        value,
        debouncedQuery
      }),
      linearAvailable: linearAvailable && !linearUrlLookupFailed,
      linearIssues: prioritizeSmartWorkspaceLinearIssueResults(
        value,
        getVisibleHeldProviderResults({
          items: linearIssues,
          value,
          debouncedQuery: linearUrlIntentOwnsInput ? value : debouncedQuery
        })
      ),
      linearUrlIntentOwnsResults: true,
      listsBranches: foundation.listsBranches,
      githubUrlIntent,
      gitlabUrlIntent,
      mode,
      resultLimit: RESULT_LIMIT,
      value
    })
    return foundation.typedTextEnabled
      ? results
      : results.filter((row) => !isTypedTextSourceRow(row))
  }, [
    foundation.typedTextEnabled,
    foundation.listsBranches,
    branches,
    branchResultsSource,
    debouncedQuery,
    excludedBranchNames,
    githubItems,
    githubItemType,
    githubNumberChoice,
    githubUrlIntent,
    gitlabSourceAvailable,
    gitlabItems,
    gitlabUrlIntent,
    jiraSource.accountChoices,
    giteaItems,
    jiraSource.intent,
    jiraSource.issue,
    jiraIssues,
    linearAvailable,
    linearIssues,
    linearUrlIntentOwnsInput,
    linearUrlLookupFailed,
    mode,
    selectedRepo?.id,
    value
  ])
  const { typedTextActionRow, searchResultRows } = useMemo(() => {
    const typedTextRow = rows.find(isTypedTextSourceRow) ?? null
    return {
      typedTextActionRow: typedTextRow,
      searchResultRows: typedTextRow ? rows.filter((row) => row !== typedTextRow) : rows
    }
  }, [rows])

  // Why: live input leads debounced search; freeze highlight until the query catches up.
  const valueWithinSourceLimit = isSmartWorkspaceSourceQueryWithinLimit(value)
  const debouncedQueryWithinSourceLimit = isSmartWorkspaceSourceQueryWithinLimit(debouncedQuery)
  const trimmedValue = valueWithinSourceLimit ? value.trim() : ''
  const trimmedDebouncedQuery = debouncedQueryWithinSourceLimit ? debouncedQuery.trim() : ''
  const isQueryStale =
    !githubNumberChoice &&
    !linearUrlIntentOwnsInput &&
    trimmedValue.length > 0 &&
    trimmedDebouncedQuery !== trimmedValue
  const githubNumber = /^#\d+$/.test(trimmedValue) ? Number(trimmedValue.slice(1)) : null
  // Why: unambiguous refs highlight their source row instead of the typed-text fallback.
  const sourceIntent = useMemo<'github' | 'gitlab' | 'linear' | 'jira' | null>(() => {
    if (!isSmartWorkspaceSourceQueryWithinLimit(value)) {
      return null
    }
    const trimmed = value.trim()
    if (!trimmed) {
      return null
    }
    if (jiraSource.intent) {
      return 'jira'
    }
    if (githubNumber !== null || githubUrlIntent !== null) {
      return 'github'
    }
    if (parseGitLabIssueOrMRLink(trimmed) !== null) {
      return 'gitlab'
    }
    if (linearAvailable) {
      const linearIntent = parseBoundedSmartWorkspaceLinearIssueInput(trimmed)
      if (
        linearIntent &&
        rows.some(
          (row) =>
            row.kind === 'linear' && isSmartWorkspaceLinearIssueIntentMatch(linearIntent, row.issue)
        )
      ) {
        return 'linear'
      }
    }
    return null
  }, [githubNumber, githubUrlIntent, jiraSource.intent, linearAvailable, rows, value])
  // Why: a slow host status read must not let Enter accept a pasted Linear URL as plain text.
  const unresolvedLinearUrlIntent =
    linearUrlIntentOwnsInput &&
    sourceIntent !== 'linear' &&
    (!linearStatusChecked ||
      (linearAvailable && (linearLoading || settledLinearUrlQuery !== linearQuery.trim())))
  const blockingTaskUrlResolution = isBlockingTaskUrlResolution({
    sourceIntent: sourceIntent === 'github' || sourceIntent === 'gitlab' ? sourceIntent : null,
    isQueryStale,
    githubLoading: githubLoading && !githubNumberChoice,
    gitlabLoading
  })
  const resolvedCommandValue = resolveSmartWorkspaceCommandValue({
    currentValue: commandValue,
    rows,
    isQueryStale,
    githubNumber,
    // An intent pins the highlight to its first row; a question lets the arrow keys choose.
    sourceIntent: githubNumberChoice ? null : sourceIntent
  })
  // Why: ignored stale cmdk changes must not reappear after the query settles.
  useEffect(() => {
    if (commandValue === resolvedCommandValue) {
      return
    }
    setCommandValue(resolvedCommandValue)
  }, [commandValue, resolvedCommandValue, setCommandValue])
  const showLinearUrlLoadingFeedback =
    linearLoading && linearUrlIntentOwnsInput && linearUrlLoadingFeedbackQuery === linearQuery
  const visibleLinearLoading =
    linearLoading && (!linearUrlIntentOwnsInput || showLinearUrlLoadingFeedback)
  const loading = jiraSource.intent
    ? jiraSource.loading
    : githubLoading ||
      gitlabLoading ||
      giteaLoading ||
      branchesLoading ||
      visibleLinearLoading ||
      jiraLoading ||
      (mode === 'jira' && !foundation.disabled && !foundation.jiraConnection.loaded)
  // Why: only spin on first load, not refreshes with retained rows.
  const showSearchSpinner = loading && searchResultRows.length === 0
  const ActiveInputIcon =
    mode === 'text' ? CaseSensitive : showSearchSpinner ? LoaderCircle : Search

  return {
    rows,
    typedTextActionRow,
    searchResultRows,
    isQueryStale,
    resolvedCommandValue,
    loading,
    showSearchSpinner,
    linearUrlIntent,
    linearUrlIntentOwnsInput,
    linearQuery,
    unresolvedLinearUrlIntent,
    blockingTaskUrlResolution,
    showLinearUrlLoadingFeedback,
    reserveLinearLoadingResults: unresolvedLinearUrlIntent && searchResultRows.length === 0,
    ActiveInputIcon,
    selectJiraAccount: jiraSource.selectAccount,
    jiraBoundSourceContext: jiraSource.boundSourceContext
  }
}
