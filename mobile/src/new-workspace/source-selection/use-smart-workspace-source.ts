import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { GitLabWorkItem } from '#shared/gitlab/gitlab-types'
import {
  buildSmartWorkspaceSourceRows,
  getSmartWorkspaceEmptyHint,
  isBlockingJiraUrlIntent,
  type SmartNameMode,
  type SmartWorkspaceSourceRow
} from '#shared/new-workspace/smart-workspace-source-results'
import type { JiraIssue, JiraSite, JiraSiteSelection } from '#shared/jira/jira-types'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { parseGitLabIssueOrMRLink } from '#shared/new-workspace/gitlab-links'
import { fanOutSmartSearch, type SmartFanOutResult } from './smart-source-fan-out'
import { lookupJiraIssueByUrl } from '../../tasks/providers/jira/jira-mobile-url-lookup'
import type { MrStateFilter } from './mobile-composer-source-types'
import {
  findRepoMatchingSlugForPaste,
  lookupGitHubItemByNumber,
  lookupGitHubItemByOwnerRepo,
  lookupGitLabItemByPath,
  resolvePasteIntent,
  type PasteIntent,
  type PasteRepoCandidate
} from './smart-source-paste-intent'

const DEBOUNCE_MS = 200
const RESULT_LIMIT = 36

type SmartCrossRepoPrompt = {
  link: {
    slug: { owner: string; repo: string; host?: string }
    number: number
    type: 'issue' | 'pr'
  }
  matchingRepo: PasteRepoCandidate
}

type UseSmartWorkspaceSourceArgs = {
  client: RpcClient | null
  enabled: boolean
  mode: SmartNameMode
  query: string
  repoId: string | null
  githubAvailable: boolean
  gitlabAvailable: boolean
  linearAvailable: boolean
  jiraAvailable: boolean
  mrStateFilter: MrStateFilter
  linearWorkspaceId?: string | null
  jiraSiteId?: JiraSiteSelection | null
  jiraSites: readonly JiraSite[]
  repos: readonly PasteRepoCandidate[]
}

const EMPTY_FAN: SmartFanOutResult = {
  githubItems: [],
  gitlabItems: [],
  linearIssues: [],
  jiraIssues: [],
  branches: [],
  needsGitHubRemote: false,
  error: ''
}

type PasteResolved = {
  github: GitHubWorkItem | null
  gitlab: GitLabWorkItem | null
  jira: JiraIssue | null
  jiraFailed: boolean
}

const EMPTY_PASTE: PasteResolved = { github: null, gitlab: null, jira: null, jiraFailed: false }

type SearchResult = PasteLookup & {
  client: RpcClient
  mode: SmartNameMode
  repoId: string | null
  query: string
  fan: SmartFanOutResult
}

export function useSmartWorkspaceSource(args: UseSmartWorkspaceSourceArgs) {
  const {
    client,
    enabled,
    mode,
    query,
    repoId,
    githubAvailable,
    gitlabAvailable,
    linearAvailable,
    jiraAvailable,
    mrStateFilter,
    linearWorkspaceId,
    jiraSiteId,
    jiraSites,
    repos
  } = args
  const t = useMobileTranslation()
  const [result, setResult] = useState<SearchResult | null>(null)
  const [loading, setLoading] = useState(false)
  const intent = useMemo(() => resolvePasteIntent(query), [query])
  // Search rows and notices hold while typing; a paste lookup or switch prompt only applies to its own query.
  const scopeResult =
    enabled && result?.client === client && result.mode === mode && result.repoId === repoId
      ? result
      : null
  const fan = scopeResult?.fan ?? EMPTY_FAN
  const queryResult = scopeResult?.query === query.trim() ? scopeResult : null
  const paste = queryResult?.paste ?? EMPTY_PASTE
  const dismissedPasteRef = useRef<{
    client: RpcClient | null
    repoId: string | null
    query: string
  } | null>(null)
  const repoSlugCacheRef = useRef<
    Map<string, { owner: string; repo: string; host?: string } | null>
  >(new Map())

  useEffect(() => {
    const trimmed = query.trim()
    if (!enabled) {
      dismissedPasteRef.current = null
    } else if (
      dismissedPasteRef.current &&
      (dismissedPasteRef.current.client !== client ||
        dismissedPasteRef.current.repoId !== repoId ||
        dismissedPasteRef.current.query !== trimmed)
    ) {
      dismissedPasteRef.current = null
    }
    if (!client || !enabled || mode === 'text') {
      setResult(null)
      setLoading(false)
      return
    }
    setLoading(true)
    let stale = false
    const timer = setTimeout(() => {
      void runSmartSearch({
        client,
        mode,
        query,
        intent,
        repoId,
        githubAvailable,
        gitlabAvailable,
        linearAvailable,
        jiraAvailable,
        mrStateFilter,
        linearWorkspaceId,
        jiraSiteId,
        jiraSites,
        repos,
        dismissedPasteRef,
        repoSlugCache: repoSlugCacheRef.current
      })
        .then((next) => {
          if (stale) {
            return
          }
          const dismissed = dismissedPasteRef.current
          const crossRepoPrompt =
            dismissed &&
            dismissed.client === client &&
            dismissed.repoId === repoId &&
            dismissed.query === trimmed
              ? null
              : next.crossRepoPrompt
          setResult({ ...next, crossRepoPrompt, client, mode, repoId, query: trimmed })
          setLoading(false)
        })
        .catch(() => {
          if (!stale) {
            setLoading(false)
          }
        })
    }, DEBOUNCE_MS)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [
    client,
    enabled,
    mode,
    query,
    intent,
    repoId,
    githubAvailable,
    gitlabAvailable,
    linearAvailable,
    jiraAvailable,
    mrStateFilter,
    linearWorkspaceId,
    jiraSiteId,
    jiraSites,
    repos
  ])

  const rows = useMemo<SmartWorkspaceSourceRow[]>(
    () =>
      buildSmartWorkspaceSourceRows({
        branches: fan.branches,
        githubItems: paste.github ? [paste.github] : fan.githubItems,
        // Exact GitHub and GitLab lookups follow transfers and renames, so only held search rows are filtered by URL.
        githubUrlIntent: !paste.github && intent?.kind === 'github-link' ? intent.link : null,
        gitlabAvailable,
        gitlabItems: paste.gitlab ? [paste.gitlab] : fan.gitlabItems,
        gitlabUrlIntent: paste.gitlab ? null : parseGitLabIssueOrMRLink(query),
        jiraIntent: isBlockingJiraUrlIntent(mode, query),
        jiraIssue: paste.jira,
        jiraIssues: fan.jiraIssues,
        linearAvailable,
        linearIssues: fan.linearIssues,
        linearUrlIntentOwnsResults: true,
        mode,
        resultLimit: RESULT_LIMIT,
        value: query
      }),
    [fan, gitlabAvailable, intent, linearAvailable, mode, paste, query]
  )

  const dismissCrossRepoPrompt = useCallback(() => {
    dismissedPasteRef.current = { client, repoId, query: query.trim() }
    setResult((previous) => previous && { ...previous, crossRepoPrompt: null })
  }, [client, query, repoId])

  return {
    rows,
    /** The rows still answer the search before this one. */
    rowsPending: queryResult === null,
    loading,
    error: paste.jiraFailed
      ? t(
          'newWorkspace.errors.jiraLinkFailed',
          "Couldn't load this Jira link. Clear the field and paste it again."
        )
      : fan.error,
    needsGitHubRemote: fan.needsGitHubRemote,
    // A link Jira was asked about is a finished search, so "start typing" would be wrong.
    emptyHint:
      jiraAvailable && isBlockingJiraUrlIntent(mode, query)
        ? null
        : getSmartWorkspaceEmptyHint(mode),
    crossRepoPrompt: queryResult?.crossRepoPrompt ?? null,
    dismissCrossRepoPrompt
  }
}

type PasteLookup = { paste: PasteResolved; crossRepoPrompt: SmartCrossRepoPrompt | null }

const EMPTY_PASTE_LOOKUP: PasteLookup = {
  paste: EMPTY_PASTE,
  crossRepoPrompt: null
}

async function resolvePastedItem(args: {
  client: RpcClient
  intent: NonNullable<ReturnType<typeof resolvePasteIntent>>
  repoId: string
  repos: readonly PasteRepoCandidate[]
  repoSlugCache: Map<string, { owner: string; repo: string; host?: string } | null>
}): Promise<PasteLookup> {
  const { client, intent, repoId, repos, repoSlugCache } = args
  if (intent.kind === 'github-number') {
    return {
      paste: {
        ...EMPTY_PASTE,
        github: await lookupGitHubItemByNumber(client, repoId, intent.number)
      },
      crossRepoPrompt: null
    }
  }
  if (intent.kind === 'github-link') {
    const matchingRepo = await findRepoMatchingSlugForPaste(
      client,
      // The picked repo first: another clone of it carries the same slug.
      [...repos].sort((a, b) => Number(b.id === repoId) - Number(a.id === repoId)),
      intent.link.slug,
      repoSlugCache
    )
    if (matchingRepo && matchingRepo.id !== repoId) {
      return {
        paste: EMPTY_PASTE,
        crossRepoPrompt: { link: intent.link, matchingRepo }
      }
    }
    return {
      paste: {
        ...EMPTY_PASTE,
        github: await lookupGitHubItemByOwnerRepo(
          client,
          repoId,
          intent.link.slug,
          intent.link.number,
          intent.link.type
        )
      },
      crossRepoPrompt: null
    }
  }
  return {
    paste: { ...EMPTY_PASTE, gitlab: await lookupGitLabItemByPath(client, repoId, intent.link) },
    crossRepoPrompt: null
  }
}

async function runSmartSearch(args: {
  client: RpcClient
  mode: SmartNameMode
  query: string
  intent: PasteIntent
  repoId: string | null
  githubAvailable: boolean
  gitlabAvailable: boolean
  linearAvailable: boolean
  jiraAvailable: boolean
  mrStateFilter: MrStateFilter
  linearWorkspaceId: string | null | undefined
  jiraSiteId: JiraSiteSelection | null | undefined
  jiraSites: readonly JiraSite[]
  repos: readonly PasteRepoCandidate[]
  dismissedPasteRef: {
    current: { client: RpcClient | null; repoId: string | null; query: string } | null
  }
  repoSlugCache: Map<string, { owner: string; repo: string; host?: string } | null>
}): Promise<{
  fan: SmartFanOutResult
  paste: PasteResolved
  crossRepoPrompt: SmartCrossRepoPrompt | null
}> {
  const { client, mode, query, repoId, repos, dismissedPasteRef, repoSlugCache } = args
  const paste: PasteResolved = { ...EMPTY_PASTE }

  // Exact Jira URL lookup needs no fan-out; other provider results would be discarded.
  if (args.jiraAvailable && isBlockingJiraUrlIntent(mode, query)) {
    try {
      paste.jira = await lookupJiraIssueByUrl(client, query, args.jiraSites)
    } catch {
      paste.jiraFailed = true
    }
    return { fan: EMPTY_FAN, paste, crossRepoPrompt: null }
  }

  const dismissed = dismissedPasteRef.current
  const isDismissed =
    dismissed !== null &&
    dismissed.client === client &&
    dismissed.repoId === repoId &&
    dismissed.query === query.trim()
  const intent = mode === 'branches' || isDismissed ? null : args.intent
  // Exact paste lookup and provider search use independent endpoints; run together to avoid a second round-trip delay.
  const [fan, pasteLookup] = await Promise.all([
    fanOutSmartSearch(args),
    intent && repoId
      ? resolvePastedItem({ client, intent, repoId, repos, repoSlugCache }).catch(
          // Failed exact lookup can still use provider fan-out results.
          () => EMPTY_PASTE_LOOKUP
        )
      : Promise.resolve(EMPTY_PASTE_LOOKUP)
  ])
  return { fan, paste: pasteLookup.paste, crossRepoPrompt: pasteLookup.crossRepoPrompt }
}
