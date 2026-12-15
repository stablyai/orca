import { useCallback, useEffect, useRef, useSyncExternalStore, type RefObject } from 'react'

export const EDITOR_PARK_SCOPE_ATTR = 'data-editor-park-scope'

const activeDraftsByScope = new Map<string, Set<object>>()
const scopeByToken = new WeakMap<object, string>()
const listeners = new Set<() => void>()
const noopUnsubscribe = (): void => {}
const subscribeToNothing = (): (() => void) => noopUnsubscribe
const alwaysFalse = (): boolean => false

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

export function getEditorParkScopeId(element: Element | null | undefined): string | null {
  if (!element) {
    return null
  }
  return (
    element.closest(`[${EDITOR_PARK_SCOPE_ATTR}]`)?.getAttribute(EDITOR_PARK_SCOPE_ATTR) ?? null
  )
}

/**
 * Registers or clears an active transient draft for a specific editor parking scope.
 * Standalone surfaces outside any TabGroupEditorSlot have no scopeId and are ignored so they never block unrelated hidden editors.
 */
export function setActiveDiffCommentDraft(
  token: object,
  active: boolean,
  scopeId?: string | null
): void {
  if (active) {
    if (!scopeId) {
      return
    }
    const previousScope = scopeByToken.get(token)
    if (previousScope && previousScope !== scopeId) {
      const prevSet = activeDraftsByScope.get(previousScope)
      if (prevSet?.delete(token) && prevSet.size === 0) {
        activeDraftsByScope.delete(previousScope)
      }
    }
    let scopeSet = activeDraftsByScope.get(scopeId)
    const wasEmpty = !scopeSet || scopeSet.size === 0
    if (!scopeSet) {
      scopeSet = new Set()
      activeDraftsByScope.set(scopeId, scopeSet)
    }
    scopeSet.add(token)
    scopeByToken.set(token, scopeId)
    if (wasEmpty || (previousScope && previousScope !== scopeId)) {
      notify()
    }
    return
  }
  const trackedScope = scopeByToken.get(token) ?? scopeId ?? null
  scopeByToken.delete(token)
  if (!trackedScope) {
    return
  }
  const scopeSet = activeDraftsByScope.get(trackedScope)
  if (scopeSet?.delete(token) && scopeSet.size === 0) {
    activeDraftsByScope.delete(trackedScope)
    notify()
  }
}

export function hasActiveDiffCommentDraft(scopeId: string): boolean {
  return (activeDraftsByScope.get(scopeId)?.size ?? 0) > 0
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** True while any inline comment or annotation draft is active in this editor view; pass null to pause subscription. */
export function useHasActiveDiffCommentDraft(scopeId: string | null): boolean {
  const getSnapshot = useCallback(
    () => (scopeId ? hasActiveDiffCommentDraft(scopeId) : false),
    [scopeId]
  )
  return useSyncExternalStore(
    scopeId ? subscribe : subscribeToNothing,
    scopeId ? getSnapshot : alwaysFalse,
    alwaysFalse
  )
}

/** Registers an active inline edit or annotation draft against its enclosing editor slot until closed or unmounted. */
export function useActiveEditorTransientDraft(
  active: boolean,
  elementRef: RefObject<Element | null>
): void {
  const tokenRef = useRef<object | null>(null)
  useEffect(() => {
    if (!active) {
      return
    }
    const scopeId = getEditorParkScopeId(elementRef.current)
    if (!scopeId) {
      return
    }
    const token = tokenRef.current ?? (tokenRef.current = {})
    setActiveDiffCommentDraft(token, true, scopeId)
    return () => {
      setActiveDiffCommentDraft(token, false)
    }
  }, [active, elementRef])
}

/** Tracks park protection across an editor draft's full lifetime (open zone, collapse stash, reanchor, and failed submit). */
export function useEditorScopedDraftProtection(
  getDomNode: (() => Element | null) | null
): (hasDraft: boolean, node?: Element | null) => void {
  const tokenRef = useRef<object | null>(null)
  const scopeIdRef = useRef<string | null>(null)

  useEffect(() => {
    const scopeId = getEditorParkScopeId(getDomNode?.())
    if (scopeId) {
      scopeIdRef.current = scopeId
    }
  }, [getDomNode])

  useEffect(() => {
    return () => {
      if (tokenRef.current) {
        setActiveDiffCommentDraft(tokenRef.current, false)
      }
    }
  }, [])

  return useCallback((hasDraft: boolean, node?: Element | null): void => {
    const scopeId = getEditorParkScopeId(node) ?? scopeIdRef.current
    if (scopeId) {
      scopeIdRef.current = scopeId
    }
    const token = tokenRef.current ?? (hasDraft ? (tokenRef.current = {}) : null)
    if (token) {
      setActiveDiffCommentDraft(token, hasDraft, scopeIdRef.current)
    }
  }, [])
}
