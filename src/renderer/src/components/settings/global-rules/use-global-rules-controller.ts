import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import {
  linkGlobalRulesTarget,
  readGlobalRules,
  saveGlobalRules,
  unlinkGlobalRulesTarget
} from '@/runtime/global-rules/global-rules-client'
import type {
  GlobalRulesConflictResolution,
  GlobalRulesState,
  GlobalRulesTargetId,
  GlobalRulesTargetState
} from '../../../../../shared/global-rules/global-rules-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message
  }
  return fallback
}

export function useGlobalRulesController(target: RuntimeClientTarget) {
  const t = useTranslate()
  const [state, setState] = useState<GlobalRulesState | null>(null)
  const [draft, setDraft] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [busyTargetId, setBusyTargetId] = useState<GlobalRulesTargetId | 'all' | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [conflictTarget, setConflictTarget] = useState<GlobalRulesTargetState | null>(null)
  const generationRef = useRef(0)
  const mountedRef = useRef(true)
  const stateRef = useRef<GlobalRulesState | null>(null)
  const draftRef = useRef('')

  stateRef.current = state
  draftRef.current = draft

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const applyLoadedState = useCallback((next: GlobalRulesState, preserveDirtyDraft = false) => {
    const prev = stateRef.current
    const shouldReplaceDraft = !preserveDirtyDraft || !prev || prev.content === draftRef.current
    setState(next)
    if (shouldReplaceDraft) {
      setDraft(next.content)
    }
  }, [])

  const load = useCallback(async () => {
    const generation = ++generationRef.current
    setLoading(true)
    setLoadError(null)
    try {
      const next = await readGlobalRules(target)
      if (!mountedRef.current || generationRef.current !== generation) {
        return
      }
      setState(next)
      setDraft(next.content)
    } catch (error) {
      if (!mountedRef.current || generationRef.current !== generation) {
        return
      }
      setLoadError(
        errorMessage(
          error,
          t('settings.globalRules.loadFailed', 'Could not read global rules from this host.')
        )
      )
    } finally {
      if (mountedRef.current && generationRef.current === generation) {
        setLoading(false)
      }
    }
  }, [target, t])

  useEffect(() => {
    void load()
  }, [load])

  const isDirty = state !== null && draft !== state.content

  const handleSave = useCallback(async () => {
    if (!state || saving) {
      return
    }
    setSaving(true)
    try {
      const next = await saveGlobalRules(target, draft)
      if (!mountedRef.current) {
        return
      }
      setState(next)
      setDraft(next.content)
      toast.success(t('settings.globalRules.savedToast', 'Global rules saved'))
    } catch (error) {
      toast.error(
        errorMessage(error, t('settings.globalRules.saveFailed', 'Failed to save global rules.'))
      )
    } finally {
      if (mountedRef.current) {
        setSaving(false)
      }
    }
  }, [draft, saving, state, target, t])

  const runLink = useCallback(
    async (row: GlobalRulesTargetState, onConflict: GlobalRulesConflictResolution = 'refuse') => {
      setBusyTargetId(row.id)
      try {
        const result = await linkGlobalRulesTarget(target, row.id, onConflict)
        if (!mountedRef.current) {
          return
        }
        applyLoadedState(result.state, onConflict !== 'import-and-replace')
        setConflictTarget(null)
        toast.success(
          result.backupDisplayPath
            ? t(
                'settings.globalRules.linkedWithBackupToast',
                'Synced {{agent}} (backup saved to {{backup}})',
                { agent: row.displayName, backup: result.backupDisplayPath }
              )
            : t('settings.globalRules.linkedToast', 'Synced {{agent}}', {
                agent: row.displayName
              })
        )
      } catch (error) {
        toast.error(
          errorMessage(
            error,
            t('settings.globalRules.linkFailed', 'Could not link {{agent}}.', {
              agent: row.displayName
            })
          )
        )
      } finally {
        if (mountedRef.current) {
          setBusyTargetId(null)
        }
      }
    },
    [applyLoadedState, target, t]
  )

  const runUnlink = useCallback(
    async (row: GlobalRulesTargetState) => {
      setBusyTargetId(row.id)
      try {
        const result = await unlinkGlobalRulesTarget(target, row.id)
        if (!mountedRef.current) {
          return
        }
        applyLoadedState(result.state, true)
        toast.success(
          t('settings.globalRules.unlinkedToast', 'Unlinked {{agent}}', {
            agent: row.displayName
          })
        )
      } catch (error) {
        toast.error(
          errorMessage(
            error,
            t('settings.globalRules.unlinkFailed', 'Could not unlink {{agent}}.', {
              agent: row.displayName
            })
          )
        )
      } finally {
        if (mountedRef.current) {
          setBusyTargetId(null)
        }
      }
    },
    [applyLoadedState, target, t]
  )

  const { primaryTargets, otherTargets, linkableDetected } = useMemo(() => {
    const all = state?.targets ?? []
    const primary: GlobalRulesTargetState[] = []
    const other: GlobalRulesTargetState[] = []
    for (const entry of all) {
      if (entry.installed || entry.status !== 'unlinked') {
        primary.push(entry)
      } else {
        other.push(entry)
      }
    }
    const linkable = primary.filter(
      (entry) => entry.installed && (entry.status === 'unlinked' || entry.status === 'stale-copy')
    )
    return { primaryTargets: primary, otherTargets: other, linkableDetected: linkable }
  }, [state])

  const handleLinkAllDetected = useCallback(async () => {
    if (linkableDetected.length === 0 || busyTargetId !== null) {
      return
    }
    setBusyTargetId('all')
    let latestState: GlobalRulesState | null = null
    let syncedCount = 0
    try {
      for (const row of linkableDetected) {
        const result = await linkGlobalRulesTarget(target, row.id, 'refuse')
        latestState = result.state
        syncedCount += 1
      }
      if (mountedRef.current && latestState) {
        applyLoadedState(latestState, true)
        toast.success(
          t('settings.globalRules.syncedAllToast', 'Synced {{count}} agents', {
            count: syncedCount,
            defaultValue_one: 'Synced {{count}} agent'
          })
        )
      }
    } catch (error) {
      if (mountedRef.current && latestState) {
        applyLoadedState(latestState, true)
      }
      toast.error(
        errorMessage(
          error,
          t('settings.globalRules.syncAllFailed', 'Some agents could not be synced.')
        )
      )
    } finally {
      if (mountedRef.current) {
        setBusyTargetId(null)
      }
    }
  }, [applyLoadedState, busyTargetId, linkableDetected, target, t])

  return {
    state,
    draft,
    setDraft,
    loading,
    saving,
    busyTargetId,
    loadError,
    conflictTarget,
    setConflictTarget,
    isDirty,
    primaryTargets,
    otherTargets,
    linkableDetected,
    load,
    handleSave,
    runLink,
    runUnlink,
    handleLinkAllDetected
  }
}
