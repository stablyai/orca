import { projectDesktopTree } from './desktop-tree'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import { useAgentPresentation } from './useWorktreeAgentRows'

export function useDesktopTree(worktreeId: string, roots: readonly string[], local: boolean) {
  const [detached, setDetached] = useState<ReadonlySet<string>>(() => new Set())
  const toggleParent = useCallback(
    (key: string) =>
      setDetached((previous) => {
        const next = new Set(previous)
        if (!next.delete(key)) {
          next.add(key)
        }
        return next
      }),
    []
  )
  const [enabled, setEnabled] = useState(false)
  const [result, setResult] = useState<{
    request: string
    pairs: [string, string][]
    failed: boolean
  }>()
  const ids = useAgentPresentation(
    `roots\0${worktreeId}`,
    useCallback(
      (p) =>
        JSON.stringify(
          roots
            .flatMap((key) => {
              if (p.row(key)?.agentType !== 'claude') {
                return []
              }
              const id = chatPaneKeySessionId(key)
              return id ? [id] : []
            })
            .sort()
        ),
      [roots]
    )
  )
  const sessions = useMemo<string[]>(() => JSON.parse(ids), [ids])
  const available =
    local &&
    sessions.length > 1 &&
    Boolean(window.api.aiVault.desktopParents) &&
    ['win32', 'darwin'].includes(window.api.platform.get().platform)
  const request = JSON.stringify([worktreeId, ids])
  useEffect(() => {
    if (!enabled || !available) {
      return
    }
    let stale = false
    void window.api.aiVault.desktopParents?.(worktreeId, sessions).then(
      (pairs) => {
        if (!stale) {
          setResult({ request, pairs, failed: false })
        }
      },
      () => {
        if (!stale) {
          setResult({ request, pairs: [], failed: true })
        }
      }
    )
    return () => {
      stale = true
    }
  }, [enabled, available, worktreeId, sessions, request])
  const current = enabled && available && result?.request === request ? result : undefined
  const tree = useMemo(
    () => (current?.pairs.length ? projectDesktopTree(roots, current.pairs, detached) : undefined),
    [roots, current, detached]
  )
  return {
    available,
    toggleParent,
    enabled,
    tree,
    loading: enabled && !current,
    failed: current?.failed,
    toggle: () => {
      setResult(undefined)
      setEnabled(!enabled)
    }
  }
}
