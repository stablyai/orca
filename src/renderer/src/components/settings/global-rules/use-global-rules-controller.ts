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
import {
  globalRulesErrorMessage,
  partitionGlobalRulesTargets
} from './global-rules-controller-helpers'

export function useGlobalRulesController(
  target: RuntimeClientTarget,
  options?: {
    onDirtyChange?: (dirty: boolean) => void
    discardSignal?: number
  }
) {
  const onDirtyChange = options?.onDirtyChange
  const discardSignal = options?.discardSignal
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
  const tRef = useRef(t)
  const lastDiscardSignalRef = useRef(discardSignal)

  const targetEnvironmentId = target.kind === 'environment' ? target.environmentId : null
  const stableTarget = useMemo<RuntimeClientTarget>(
    () =>
      targetEnvironmentId === null
        ? { kind: 'local' }
        : { kind: 'environment', environmentId: targetEnvironmentId },
    [targetEnvironmentId]
  )

  stateRef.current = state
  draftRef.current = draft
  tRef.current = t

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const invalidatePendingLoads = useCallback(() => {
    generationRef.current += 1
    setLoading(false)
  }, [])

  const applyLoadedState = useCallback((next: GlobalRulesState, preserveDirtyDraft = false) => {
    const prev = stateRef.current
    const shouldReplaceDraft = !preserveDirtyDraft || !prev || prev.content === draftRef.current
    stateRef.current = next
    setState(next)
    if (shouldReplaceDraft) {
      draftRef.current = next.content
      setDraft(next.content)
    }
  }, [])

  const load = useCallback(async () => {
    const generation = ++generationRef.current
    setLoading(true)
    setLoadError(null)
    try {
      const next = await readGlobalRules(stableTarget)
      if (!mountedRef.current || generationRef.current !== generation) {
        return
      }
      applyLoadedState(next)
    } catch (error) {
      if (!mountedRef.current || generationRef.current !== generation) {
        return
      }
      setLoadError(
        globalRulesErrorMessage(
          error,
          tRef.current(
            'settings.globalRules.loadFailed',
            'Could not read global rules from this host.'
          )
        )
      )
    } finally {
      if (mountedRef.current && generationRef.current === generation) {
        setLoading(false)
      }
    }
  }, [applyLoadedState, stableTarget])

  useEffect(() => {
    void load()
  }, [load])

  const isDirty = state !== null && draft !== state.content

  useEffect(() => {
    onDirtyChange?.(isDirty)
  }, [isDirty, onDirtyChange])

  useEffect(() => {
    return () => {
      onDirtyChange?.(false)
    }
  }, [onDirtyChange])

  useEffect(() => {
    if (discardSignal !== lastDiscardSignalRef.current) {
      lastDiscardSignalRef.current = discardSignal
      if (stateRef.current) {
        draftRef.current = stateRef.current.content
        setDraft(stateRef.current.content)
      }
    }
  }, [discardSignal])

  const handleSave = useCallback(async () => {
    if (!stateRef.current || saving) {
      return
    }
    invalidatePendingLoads()
    setSaving(true)
    try {
      const next = await saveGlobalRules(stableTarget, draftRef.current)
      if (!mountedRef.current) {
        return
      }
      setLoadError(null)
      applyLoadedState(next)
      toast.success(tRef.current('settings.globalRules.savedToast', 'Global rules saved'))
    } catch (error) {
      toast.error(
        globalRulesErrorMessage(
          error,
          tRef.current('settings.globalRules.saveFailed', 'Failed to save global rules.')
        )
      )
    } finally {
      if (mountedRef.current) {
        setSaving(false)
      }
    }
  }, [applyLoadedState, invalidatePendingLoads, saving, stableTarget])

  const runLink = useCallback(
    async (row: GlobalRulesTargetState, onConflict: GlobalRulesConflictResolution = 'refuse') => {
      invalidatePendingLoads()
      setBusyTargetId(row.id)
      try {
        if (
          onConflict === 'import-and-replace' &&
          stateRef.current !== null &&
          draftRef.current !== stateRef.current.content
        ) {
          const saved = await saveGlobalRules(stableTarget, draftRef.current)
          if (!mountedRef.current) {
            return
          }
          stateRef.current = saved
          setState(saved)
        }
        const result = await linkGlobalRulesTarget(stableTarget, row.id, onConflict)
        if (!mountedRef.current) {
          return
        }
        applyLoadedState(result.state, onConflict !== 'import-and-replace')
        setConflictTarget(null)
        toast.success(
          result.backupDisplayPath
            ? tRef.current(
                'settings.globalRules.linkedWithBackupToast',
                'Synced {{agent}} (backup saved to {{backup}})',
                { agent: row.displayName, backup: result.backupDisplayPath }
              )
            : tRef.current('settings.globalRules.linkedToast', 'Synced {{agent}}', {
                agent: row.displayName
              })
        )
      } catch (error) {
        toast.error(
          globalRulesErrorMessage(
            error,
            tRef.current('settings.globalRules.linkFailed', 'Could not link {{agent}}.', {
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
    [applyLoadedState, invalidatePendingLoads, stableTarget]
  )

  const runUnlink = useCallback(
    async (row: GlobalRulesTargetState) => {
      invalidatePendingLoads()
      setBusyTargetId(row.id)
      try {
        const result = await unlinkGlobalRulesTarget(stableTarget, row.id)
        if (!mountedRef.current) {
          return
        }
        applyLoadedState(result.state, true)
        toast.success(
          tRef.current('settings.globalRules.unlinkedToast', 'Unlinked {{agent}}', {
            agent: row.displayName
          })
        )
      } catch (error) {
        toast.error(
          globalRulesErrorMessage(
            error,
            tRef.current('settings.globalRules.unlinkFailed', 'Could not unlink {{agent}}.', {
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
    [applyLoadedState, invalidatePendingLoads, stableTarget]
  )

  const { primaryTargets, otherTargets, linkableDetected } = useMemo(
    () => partitionGlobalRulesTargets(state?.targets ?? []),
    [state]
  )

  const handleLinkAllDetected = useCallback(async () => {
    if (linkableDetected.length === 0 || busyTargetId !== null) {
      return
    }
    invalidatePendingLoads()
    setBusyTargetId('all')
    let latestState: GlobalRulesState | null = null
    let syncedCount = 0
    try {
      for (const row of linkableDetected) {
        const result = await linkGlobalRulesTarget(stableTarget, row.id, 'refuse')
        latestState = result.state
        syncedCount += 1
      }
      if (mountedRef.current && latestState) {
        applyLoadedState(latestState, true)
        toast.success(
          tRef.current('settings.globalRules.syncedAllToast', 'Synced {{count}} agents', {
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
        globalRulesErrorMessage(
          error,
          tRef.current('settings.globalRules.syncAllFailed', 'Some agents could not be synced.')
        )
      )
    } finally {
      if (mountedRef.current) {
        setBusyTargetId(null)
      }
    }
  }, [applyLoadedState, busyTargetId, invalidatePendingLoads, linkableDetected, stableTarget])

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
