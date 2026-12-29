import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { decodeLayout, encodeLayout, updateLayout, type Layout, type Move } from './desktop-layout'
import { projectDesktopTree, type DesktopTree } from './desktop-tree'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import { useAgentPresentation } from './useWorktreeAgentRows'

export function useDesktopTree(worktreeId: string, roots: readonly string[], local: boolean) {
  const storageKey = `orca.desktopTree.v1:${worktreeId}`
  const [layout, setLayout] = useState<Layout>(() => {
    try {
      return decodeLayout(local ? localStorage.getItem(storageKey) : null)
    } catch {
      return decodeLayout(null)
    }
  })
  const { enabled, items } = layout
  const [showArchived, setShowArchived] = useState(false)
  const [move, setMove] = useState<(Move & { tree: DesktopTree }) | null>(null)
  const save = useCallback(
    (next: Layout) => {
      try {
        localStorage.setItem(storageKey, encodeLayout(next))
      } catch {
        toast.error(
          translate('sidebar.desktopTree.saveError', 'Session layout could not be saved.')
        )
        return
      }
      setLayout(next)
      return true
    },
    [storageKey]
  )
  const detached = useMemo(
    () => new Set([...items].filter(([, v]) => v.detached).map(([k]) => k)),
    [items]
  )
  const toggleParent = useCallback(
    (key: string) => {
      const restore = detached.has(key)
      save(
        updateLayout(
          layout,
          key,
          restore ? { detached: false, project: undefined, section: undefined } : { detached: true }
        )
      )
    },
    [layout, detached, save]
  )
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
    sessions.length > 0 &&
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
    () =>
      current
        ? projectDesktopTree(
            roots.filter((key) => showArchived || !items.get(key)?.archived),
            current.pairs,
            detached
          )
        : undefined,
    [roots, current, detached, items, showArchived]
  )
  return {
    available,
    toggleParent,
    move,
    setMove,
    items,
    moveSession: useCallback(
      (action: Move) => {
        if (action.name === '' || (action.kind === 'section' && action.name)) {
          save(
            updateLayout(layout, action.key, {
              [action.kind]: action.name || undefined,
              ...(action.name && tree?.parents.has(action.key) ? { detached: true } : {})
            })
          )
        } else if (tree) {
          setMove({ ...action, tree })
        }
      },
      [layout, tree, save]
    ),
    layout,
    save,
    showArchived,
    setShowArchived,
    hasArchived: roots.some((key) => items.get(key)?.archived),
    assign: (name?: string) => {
      if (!move) {
        return
      }
      const nested = move.tree.parents.has(move.key)
      save(
        updateLayout(layout, move.key, {
          [move.kind]: name,
          ...(name && nested ? { detached: true } : {})
        })
      )
      setMove(null)
    },

    enabled,
    tree,
    loading: enabled && !current,
    failed: current?.failed,
    toggle: () => {
      if (save({ ...layout, enabled: !enabled })) {
        setResult(undefined)
      }
    }
  }
}
