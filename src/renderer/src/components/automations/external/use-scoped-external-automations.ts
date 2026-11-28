import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ExternalAutomationAction } from '../../../../../shared/automations/external/external-automation'
import type { AutomationHostCatalogEntry } from '../hosts/automation-host-catalog-types'
import {
  externalAutomationScopes,
  listScopedExternalAutomationManagers,
  runScopedExternalAutomationAction,
  type ExternalAutomationScope,
  type ScopedExternalAutomationFailure,
  type ScopedExternalAutomationManager
} from './external-automation-scope-client'
import { externalAutomationScopeKey } from './external-automation-scope-keys'
import { useExternalAutomationScopeRetention } from './use-external-automation-scope-retention'

/** Keep discovered scope with every in-view manager; host-local IDs such as openclaw:local cannot reconstruct its authority. */

export type ScopedExternalAutomationsInput = {
  /** The hosts in view. Only these are probed, and only these are retained. */
  scopeEntries: readonly AutomationHostCatalogEntry[]
}

export type ScopedExternalAutomationsView = {
  managers: readonly ScopedExternalAutomationManager[]
  /** Scopes that answered with neither a manager nor a denial. */
  failures: readonly ScopedExternalAutomationFailure[]
  loading: boolean
  /** Reloads every in-view scope; safe to call from the page's refresh path. */
  reload: () => Promise<void>
  /** Re-probes the scopes that failed, past their cached error, keeping successful scopes cached. */
  retryFailures: () => Promise<void>
  runExternalAction: (
    scope: ExternalAutomationScope,
    jobId: string,
    action: ExternalAutomationAction
  ) => Promise<void>
}

const EMPTY_VIEW = {
  managers: [] as readonly ScopedExternalAutomationManager[],
  failures: [] as readonly ScopedExternalAutomationFailure[]
}

export function useScopedExternalAutomations({
  scopeEntries
}: ScopedExternalAutomationsInput): ScopedExternalAutomationsView {
  const [result, setResult] = useState(EMPTY_VIEW)
  const [loading, setLoading] = useState(true)
  useExternalAutomationScopeRetention(scopeEntries)

  const scopes = useMemo(() => externalAutomationScopes(scopeEntries), [scopeEntries])
  const signature = useMemo(
    () => scopes.map((scope) => externalAutomationScopeKey(scope)).join(' '),
    [scopes]
  )
  const scopesRef = useRef(scopes)
  scopesRef.current = scopes
  const signatureRef = useRef(signature)
  signatureRef.current = signature
  // Let the page’s mount refresh issue the first load rather than duplicating it here.
  const loadedSignatureRef = useRef(signature)
  // A selection change can overtake the probe it replaced; only the newest wins.
  const loadTokenRef = useRef(0)

  const load = useCallback(async (refreshScopeKeys?: ReadonlySet<string>): Promise<void> => {
    const token = ++loadTokenRef.current
    loadedSignatureRef.current = signatureRef.current
    setLoading(true)
    const next = await listScopedExternalAutomationManagers(
      scopesRef.current,
      refreshScopeKeys
    ).finally(() => {
      if (token === loadTokenRef.current) {
        setLoading(false)
      }
    })
    if (token !== loadTokenRef.current) {
      return
    }
    setResult({ managers: next.managers, failures: next.failures })
  }, [])
  const reload = useCallback(async (): Promise<void> => await load(), [load])
  const retryFailures = useCallback(
    async (): Promise<void> =>
      await load(
        new Set(result.failures.map((failure) => externalAutomationScopeKey(failure.scope)))
      ),
    [load, result.failures]
  )

  // The scope set is the query: when it changes, what is on screen is another host's answer.
  useEffect(() => {
    if (loadedSignatureRef.current === signature) {
      return
    }
    // Clear previous-host managers immediately; they are not evidence about the new scope.
    setResult(EMPTY_VIEW)
    void reload().catch(() => undefined)
  }, [signature, reload])

  return {
    loading,
    managers: result.managers,
    failures: result.failures,
    reload,
    retryFailures,
    runExternalAction: useCallback(
      async (scope, jobId, action) => await runScopedExternalAutomationAction(scope, jobId, action),
      []
    )
  }
}
