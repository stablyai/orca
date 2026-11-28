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
  reload: (options?: ScopedExternalAutomationsReloadOptions) => Promise<void>
  runExternalAction: (
    scope: ExternalAutomationScope,
    jobId: string,
    action: ExternalAutomationAction
  ) => Promise<void>
}

export type ScopedExternalAutomationsReloadOptions = {
  /** Scope keys to probe afresh instead of taking main's cached answer (an explicit Retry). */
  refreshScopeKeys?: Iterable<string>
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
  // A newer plain reload must not read main's cached failure while a forced probe is still running.
  const forcedScopeKeysRef = useRef(new Set<string>())

  const reload = useCallback(
    async (options?: ScopedExternalAutomationsReloadOptions): Promise<void> => {
      const token = ++loadTokenRef.current
      loadedSignatureRef.current = signatureRef.current
      for (const key of options?.refreshScopeKeys ?? []) {
        forcedScopeKeysRef.current.add(key)
      }
      const forced = new Set(forcedScopeKeysRef.current)
      setLoading(true)
      const next = await listScopedExternalAutomationManagers(scopesRef.current, forced).finally(
        () => {
          // Main now caches a fresh answer for these scopes, so later reloads may read it.
          for (const key of forced) {
            forcedScopeKeysRef.current.delete(key)
          }
          if (token === loadTokenRef.current) {
            setLoading(false)
          }
        }
      )
      if (token !== loadTokenRef.current) {
        return
      }
      setResult({ managers: next.managers, failures: next.failures })
    },
    []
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
    runExternalAction: useCallback(
      async (scope, jobId, action) => await runScopedExternalAutomationAction(scope, jobId, action),
      []
    )
  }
}
