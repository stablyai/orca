import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import {
  parseJiraIssueUrl,
  type ParsedJiraIssueUrl
} from '../../../../../shared/jira/jira-issue-url'
import {
  getTaskSourceCacheScope,
  type TaskSourceContext
} from '../../../../../shared/work-items/task-source-context'
import type { JiraIssue, JiraSite } from '../../../../../shared/jira/jira-types'
import {
  getPreferredSite,
  resolveJiraIssueUrl,
  type JiraUrlSourceError
} from './jira-issue-url-resolution'
import type { JiraSourceConnection } from './use-jira-source-connection'

const LOOKUP_DEBOUNCE_MS = 200

export type JiraUrlSourceState = {
  intent: boolean
  loading: boolean
  issue: JiraIssue | null
  boundSourceContext: TaskSourceContext | null
  accountChoices: JiraSite[]
  errorKind: JiraUrlSourceError | null
  selectAccount: (siteId: string) => void
  retry: () => void
}

type AccountSelection = {
  requestKey: string
  siteId: string
}

type JiraUrlLookupState = Pick<
  JiraUrlSourceState,
  'loading' | 'issue' | 'boundSourceContext' | 'accountChoices' | 'errorKind'
> & {
  attemptKey: string | null
}

function getRequestKey(parsed: ParsedJiraIssueUrl, sourceContext: TaskSourceContext): string {
  return `${parsed.origin}${parsed.sitePath}/browse/${parsed.issueKey}::${getTaskSourceCacheScope(sourceContext)}`
}

export function useJiraUrlSource(args: {
  value: string
  enabled: boolean
  sourceContext: TaskSourceContext | null
  connection?: JiraSourceConnection | null
}): JiraUrlSourceState {
  const readJiraStatus = useAppStore((state) => state.readJiraStatus)
  const lookupJiraIssueSummary = useAppStore((state) => state.lookupJiraIssueSummary)
  const parsed = useMemo(
    () => (args.enabled ? parseJiraIssueUrl(args.value) : null),
    [args.enabled, args.value]
  )
  const requestKey = parsed && args.sourceContext ? getRequestKey(parsed, args.sourceContext) : null
  const [selectedAccount, setSelectedAccount] = useState<AccountSelection | null>(null)
  const [retryGeneration, setRetryGeneration] = useState(0)
  const attemptKey = requestKey
    ? `${requestKey}::${selectedAccount?.requestKey === requestKey ? selectedAccount.siteId : ''}::${retryGeneration}`
    : null
  const requestGenerationRef = useRef(0)
  const consumedRetryGenerationRef = useRef(0)
  const [state, setState] = useState<JiraUrlLookupState>({
    attemptKey: null,
    loading: false,
    issue: null,
    boundSourceContext: null,
    accountChoices: [],
    errorKind: null
  })

  useEffect(() => {
    const generation = (requestGenerationRef.current += 1)
    const sourceContext = args.sourceContext
    if (!parsed || !sourceContext || !requestKey || !attemptKey) {
      return
    }
    const settle = (result: Omit<JiraUrlLookupState, 'attemptKey' | 'loading'>): void => {
      if (requestGenerationRef.current === generation) {
        setState({ ...result, attemptKey, loading: false })
      }
    }
    const fail = (errorKind: JiraUrlSourceError): void =>
      settle({ issue: null, boundSourceContext: null, accountChoices: [], errorKind })

    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      timer = null
      const run = async (): Promise<void> => {
        const explicitSiteId =
          selectedAccount?.requestKey === requestKey ? selectedAccount.siteId : null
        const resolution = await resolveJiraIssueUrl({
          parsed,
          sourceContext,
          connection: args.connection,
          force: retryGeneration > consumedRetryGenerationRef.current,
          signal: controller.signal,
          store: { readJiraStatus, lookupJiraIssueSummary },
          isSuperseded: () => requestGenerationRef.current !== generation,
          pickSite: (matches, status) =>
            getPreferredSite(matches, explicitSiteId, status.selectedSiteId, status.activeSiteId),
          onLookupStart: () => {
            consumedRetryGenerationRef.current = retryGeneration
          }
        })
        if (resolution.kind === 'superseded') {
          return
        }
        if (resolution.kind === 'failed') {
          fail(resolution.errorKind)
          return
        }
        if (resolution.kind === 'choose-account') {
          settle({
            issue: null,
            boundSourceContext: null,
            accountChoices: resolution.accountChoices,
            errorKind: null
          })
          return
        }
        settle({
          issue: resolution.issue,
          boundSourceContext: resolution.boundSourceContext,
          accountChoices: [],
          errorKind: resolution.boundSourceContext ? null : 'read-failed'
        })
      }
      void run()
    }, LOOKUP_DEBOUNCE_MS)

    return () => {
      requestGenerationRef.current += 1
      controller.abort()
      if (timer !== null) {
        clearTimeout(timer)
      }
    }
  }, [
    args.connection,
    args.sourceContext,
    attemptKey,
    lookupJiraIssueSummary,
    parsed,
    readJiraStatus,
    requestKey,
    retryGeneration,
    selectedAccount
  ])

  const selectAccount = useCallback(
    (siteId: string): void => {
      if (requestKey) {
        setSelectedAccount({ requestKey, siteId })
      }
    },
    [requestKey]
  )
  const retry = useCallback((): void => {
    setRetryGeneration((current) => current + 1)
  }, [])

  const visibleState =
    state.attemptKey === attemptKey
      ? state
      : {
          loading: attemptKey !== null,
          issue: null,
          boundSourceContext: null,
          accountChoices: [],
          errorKind: null
        }
  return {
    intent: parsed !== null,
    loading: visibleState.loading,
    issue: visibleState.issue,
    boundSourceContext: visibleState.boundSourceContext,
    accountChoices: visibleState.accountChoices,
    errorKind: visibleState.errorKind,
    selectAccount,
    retry
  }
}
