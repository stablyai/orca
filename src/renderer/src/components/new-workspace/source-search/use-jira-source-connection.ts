import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getTaskSourceCacheScope,
  getTaskSourceRuntimeSettings,
  type TaskSourceContext
} from '../../../../../shared/work-items/task-source-context'
import type { JiraConnectionStatus } from '../../../../../shared/jira/jira-types'
import {
  getProviderRuntimeContextKey,
  useProviderRuntimeSessionGeneration
} from '@/runtime/hosts/observations/provider-runtime-context'
import { recomputeOn } from '@/lib/recompute-on'
import { appStoreActions } from '@/store/actions'

export type JiraSourceConnection = {
  status: JiraConnectionStatus | null
  /** True once a status read settled for the current source context and connection revision. */
  loaded: boolean
}

type JiraSourceConnectionState = {
  loadKey: string | null
  status: JiraConnectionStatus | null
  failed: boolean
}

const UNLOADED_CONNECTION: JiraSourceConnection = { status: null, loaded: false }

/** Reuse settled status except on forced retry, failed reads or connected status without sites; those cannot resolve pasted URLs from cache. */
export function canReuseLoadedJiraStatus(
  connection: JiraSourceConnection | null | undefined,
  force: boolean
): connection is JiraSourceConnection & { status: JiraConnectionStatus } {
  const status = connection?.loaded ? connection.status : null
  if (!status || force) {
    return false
  }
  return !status.connected || (status.sites?.length ?? 0) > 0
}

export function getJiraSourceConnectionRevisionKey(
  sourceContext: TaskSourceContext | null
): string | null {
  return sourceContext
    ? getProviderRuntimeContextKey(getTaskSourceRuntimeSettings(sourceContext))
    : null
}

/** Engage only when the user reaches for Jira; retain status afterward and reread only for context/connection revisions. */
export function useJiraSourceConnection(args: {
  enabled: boolean
  sourceContext: TaskSourceContext | null
}) {
  const readJiraStatus = appStoreActions.readJiraStatus
  const contextKey = useMemo(
    () => (args.sourceContext ? getTaskSourceCacheScope(args.sourceContext) : null),
    [args.sourceContext]
  )
  const providerRuntimeSessionGeneration = useProviderRuntimeSessionGeneration()
  const revisionKey = useMemo(
    () =>
      recomputeOn([providerRuntimeSessionGeneration], () =>
        getJiraSourceConnectionRevisionKey(args.sourceContext)
      ),
    [args.sourceContext, providerRuntimeSessionGeneration]
  )
  const connectionRevision = useAppStoreKey('jiraConnectionRevisions', (jiraConnectionRevisions) =>
    revisionKey ? (jiraConnectionRevisions[revisionKey] ?? 0) : 0
  )
  // Revisions count per runtime session, so the session key keeps equal counts from aliasing across a reconnect.
  const [retryRevision, setRetryRevision] = useState(0)
  const retry = useCallback(() => setRetryRevision((revision) => revision + 1), [])
  const loadKey = contextKey
    ? `${contextKey}::${revisionKey}::${connectionRevision}::${retryRevision}`
    : null
  const sourceContextRef = useRef(args.sourceContext)
  // Commit the context before passive reads; discarded/replayed renders must not leak ref values.
  useLayoutEffect(() => {
    sourceContextRef.current = args.sourceContext
  })
  const requestedLoadKeyRef = useRef<string | null>(null)
  const [state, setState] = useState<JiraSourceConnectionState>({
    loadKey: null,
    status: null,
    failed: false
  })

  useEffect(() => {
    const sourceContext = sourceContextRef.current
    if (!args.enabled || !sourceContext || !loadKey || requestedLoadKeyRef.current === loadKey) {
      return
    }
    requestedLoadKeyRef.current = loadKey

    void readJiraStatus(sourceContext)
      .then((status) => {
        if (requestedLoadKeyRef.current === loadKey) {
          setState({ loadKey, status, failed: false })
        }
      })
      .catch(() => {
        if (requestedLoadKeyRef.current === loadKey) {
          requestedLoadKeyRef.current = null
          setState({ loadKey, status: null, failed: true })
        }
      })
  }, [args.enabled, loadKey, readJiraStatus])

  // Why: consumers use this object as an effect dependency, so it must stay referentially stable.
  return useMemo(
    () =>
      loadKey !== null && state.loadKey === loadKey
        ? { status: state.status, loaded: true, failed: state.failed, retry }
        : { ...UNLOADED_CONNECTION, failed: false, retry },
    [loadKey, state, retry]
  )
}
