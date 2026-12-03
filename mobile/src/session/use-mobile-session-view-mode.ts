import { settleSessionPreferenceRead } from './session-preference-read'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useFocusEffect } from 'expo-router'
import {
  loadDefaultSessionView,
  readSessionViewOverridesPreference,
  updateSessionViewOverride,
  type MobileSessionView,
  type SessionViewOverridesPreference
} from '../storage/session-view-preferences'

type ViewOverridesState = {
  hostId: string
  worktreeId: string
  overrides: Map<string, MobileSessionView>
  loaded: boolean
}

type ViewOverridesRuntime = {
  hostId: string
  worktreeId: string
  loadPromise: Promise<SessionViewOverridesPreference>
  currentOverrides: Map<string, MobileSessionView>
  mutationRevisions: Map<string, number>
}

function isOverrideScope(state: ViewOverridesState, hostId: string, worktreeId: string): boolean {
  return state.hostId === hostId && state.worktreeId === worktreeId
}

function mergeOverrides(
  persisted: ReadonlyMap<string, MobileSessionView>,
  current: ReadonlyMap<string, MobileSessionView>
): Map<string, MobileSessionView> {
  const merged = new Map(persisted)
  for (const [tabId, view] of current) {
    merged.set(tabId, view)
  }
  return merged
}

export type MobileSessionViewModeController = {
  ready: boolean
  isTabChatView: (tabId: string) => boolean
  setTabView: (tabId: string, view: MobileSessionView) => void
  toggleTabChatView: (tabId: string) => void
}

const NO_HOST_VIEWS: ReadonlyMap<string, MobileSessionView> = new Map()

// The host's stored view wins so every client opens a tab alike; per-tab overrides and the focus-reloaded device default cover hosts that store none.
export function useMobileSessionViewMode(args: {
  hostId: string
  worktreeId: string
  hostViews?: ReadonlyMap<string, MobileSessionView>
  /** Resolves false when the host did not store the pick; it then stops overriding the host's view. */
  onViewChosen?: (tabId: string, view: MobileSessionView) => Promise<boolean>
}): MobileSessionViewModeController {
  const { hostId, worktreeId, hostViews = NO_HOST_VIEWS, onViewChosen } = args
  // A pick shows at once and holds until the host's snapshot reports it back.
  const [pendingViews, setPendingViews] = useState<ReadonlyMap<string, MobileSessionView>>(
    () => new Map()
  )
  const onViewChosenRef = useRef(onViewChosen)
  onViewChosenRef.current = onViewChosen
  useEffect(() => {
    setPendingViews(new Map())
  }, [hostId, worktreeId])
  useEffect(() => {
    setPendingViews((current) => {
      const settled = [...current].filter(([tabId, view]) => hostViews.get(tabId) === view)
      if (settled.length === 0) {
        return current
      }
      const next = new Map(current)
      for (const [tabId] of settled) {
        next.delete(tabId)
      }
      return next
    })
  }, [hostViews])
  const scope = useMemo(() => ({ hostId, worktreeId }), [hostId, worktreeId])
  const [settledScope, setSettledScope] = useState<typeof scope | null>(null)
  const [defaultViewReady, setDefaultViewReady] = useState(false)
  const [viewOverridesState, setViewOverridesState] = useState<ViewOverridesState>(() => ({
    hostId,
    worktreeId,
    overrides: new Map(),
    loaded: false
  }))
  const viewOverridesStateRef = useRef(viewOverridesState)
  viewOverridesStateRef.current = viewOverridesState
  const viewOverridesRuntimeRef = useRef<ViewOverridesRuntime | null>(null)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const ensureViewOverridesRuntime = useCallback((scopeHostId: string, scopeWorktreeId: string) => {
    const current = viewOverridesRuntimeRef.current
    if (current?.hostId === scopeHostId && current.worktreeId === scopeWorktreeId) {
      return current
    }
    const next: ViewOverridesRuntime = {
      hostId: scopeHostId,
      worktreeId: scopeWorktreeId,
      loadPromise: settleSessionPreferenceRead(
        readSessionViewOverridesPreference(scopeHostId, scopeWorktreeId)
      ).then((preference) => preference ?? { overrides: new Map(), loaded: false }),
      currentOverrides: new Map(),
      mutationRevisions: new Map()
    }
    viewOverridesRuntimeRef.current = next
    return next
  }, [])
  const [defaultView, setDefaultView] = useState<MobileSessionView>('terminal')
  // Read default via ref so stable toggle callbacks cannot capture stale preferences.
  const defaultViewRef = useRef(defaultView)
  defaultViewRef.current = defaultView

  useEffect(() => {
    let active = true
    const runtime = ensureViewOverridesRuntime(hostId, worktreeId)
    void runtime.loadPromise.then((preference) => {
      if (!active) {
        return
      }
      // User toggles during hydration win without discarding other persisted workspace overrides.
      const merged = mergeOverrides(preference.overrides, runtime.currentOverrides)
      runtime.currentOverrides = merged
      // Unreadable overrides are not empty; fail closed to terminal until an explicit toggle.
      const next = { hostId, worktreeId, overrides: merged, loaded: preference.loaded }
      viewOverridesStateRef.current = next
      setViewOverridesState(next)
      setSettledScope(scope)
    })
    return () => {
      active = false
    }
  }, [ensureViewOverridesRuntime, hostId, worktreeId, scope])

  useFocusEffect(
    useCallback(() => {
      let active = true
      void settleSessionPreferenceRead(loadDefaultSessionView()).then((view) => {
        if (active) {
          if (view) {
            setDefaultView(view)
          }
          setDefaultViewReady(true)
        }
      })
      return () => {
        active = false
      }
    }, [])
  )

  const isTabChatView = useCallback(
    (tabId: string): boolean => {
      const chosen = pendingViews.get(tabId) ?? hostViews.get(tabId)
      if (chosen) {
        return chosen === 'chat'
      }
      if (!isOverrideScope(viewOverridesState, hostId, worktreeId)) {
        return false
      }
      const override = viewOverridesState.overrides.get(tabId)
      // Before scope hydration only explicit user toggles can enable chat; stale cross-host defaults must not.
      return (override ?? (viewOverridesState.loaded ? defaultView : 'terminal')) === 'chat'
    },
    [defaultView, hostId, hostViews, pendingViews, viewOverridesState, worktreeId]
  )
  const hostViewsRef = useRef(hostViews)
  hostViewsRef.current = hostViews
  const pendingViewsRef = useRef(pendingViews)
  pendingViewsRef.current = pendingViews

  const setTabView = useCallback(
    (tabId: string, nextView: MobileSessionView) => {
      const current = viewOverridesStateRef.current
      const currentScope = isOverrideScope(current, hostId, worktreeId)
        ? current
        : {
            hostId,
            worktreeId,
            overrides: new Map<string, MobileSessionView>(),
            loaded: false
          }
      const overrides = new Map(currentScope.overrides)
      overrides.set(tabId, nextView)
      // A pick the host already shows needs no hold: nothing would clear it.
      if (hostViewsRef.current.get(tabId) !== nextView) {
        setPendingViews((pending) => new Map(pending).set(tabId, nextView))
      } else {
        setPendingViews((pending) => {
          if (!pending.has(tabId)) {
            return pending
          }
          const next = new Map(pending)
          next.delete(tabId)
          return next
        })
      }
      const next = { ...currentScope, overrides }
      viewOverridesStateRef.current = next
      setViewOverridesState(next)

      const runtime = ensureViewOverridesRuntime(hostId, worktreeId)
      runtime.currentOverrides = overrides
      const revision = (runtime.mutationRevisions.get(tabId) ?? 0) + 1
      runtime.mutationRevisions.set(tabId, revision)
      void onViewChosenRef.current?.(tabId, nextView).then((stored) => {
        // Only the latest pick in this scope settles; an older refusal leaves a newer pick pending.
        if (
          stored ||
          !mountedRef.current ||
          viewOverridesRuntimeRef.current !== runtime ||
          runtime.mutationRevisions.get(tabId) !== revision
        ) {
          return
        }
        setPendingViews((pending) => {
          if (!pending.has(tabId)) {
            return pending
          }
          const next = new Map(pending)
          next.delete(tabId)
          return next
        })
      })
      // Enqueue individual writes immediately so remounts cannot reorder them or overwrite unrelated overrides.
      void updateSessionViewOverride(hostId, worktreeId, tabId, nextView).catch(async () => {
        if (!mountedRef.current || viewOverridesRuntimeRef.current !== runtime) {
          return
        }
        const preference = await readSessionViewOverridesPreference(hostId, worktreeId)
        // Older failed persistence cannot roll back a newer pick.
        if (
          !mountedRef.current ||
          viewOverridesRuntimeRef.current !== runtime ||
          runtime.mutationRevisions.get(tabId) !== revision
        ) {
          return
        }
        // Unreadable recovery also fails closed; do not invent empty storage or revive old optimism.
        const reconciled = preference.loaded
          ? mergeOverrides(preference.overrides, runtime.currentOverrides)
          : new Map(runtime.currentOverrides)
        const recoveredOverride = preference.loaded ? preference.overrides.get(tabId) : 'terminal'
        if (recoveredOverride) {
          reconciled.set(tabId, recoveredOverride)
        } else {
          reconciled.delete(tabId)
        }
        runtime.currentOverrides = reconciled
        const latest = viewOverridesStateRef.current
        if (!isOverrideScope(latest, hostId, worktreeId)) {
          return
        }
        const reconciledState = { ...latest, overrides: reconciled, loaded: preference.loaded }
        viewOverridesStateRef.current = reconciledState
        setViewOverridesState(reconciledState)
      })
    },
    [ensureViewOverridesRuntime, hostId, worktreeId]
  )

  const toggleTabChatView = useCallback(
    (tabId: string) => {
      const current = viewOverridesStateRef.current
      const fallbackView = current.loaded ? defaultViewRef.current : 'terminal'
      const chosen = pendingViewsRef.current.get(tabId) ?? hostViewsRef.current.get(tabId)
      const currentlyChat = chosen
        ? chosen === 'chat'
        : isOverrideScope(current, hostId, worktreeId) &&
          (current.overrides.get(tabId) ?? fallbackView) === 'chat'
      setTabView(tabId, currentlyChat ? 'terminal' : 'chat')
    },
    [hostId, setTabView, worktreeId]
  )

  return {
    ready: defaultViewReady && settledScope === scope,
    isTabChatView,
    setTabView,
    toggleTabChatView
  }
}
