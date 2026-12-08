import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { readGlobalRules, saveGlobalRules } from '@/runtime/global-rules/global-rules-client'
import type {
  GlobalRulesState,
  GlobalRulesTargetId,
  GlobalRulesTargetState
} from '../../../../../shared/global-rules/global-rules-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  globalRulesErrorMessage,
  partitionGlobalRulesTargets,
  toastGlobalRulesError
} from './global-rules-controller-helpers'
import { useGlobalRulesTargetActions } from './use-global-rules-target-actions'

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
  const savingRef = useRef(false)
  const busyTargetIdRef = useRef<GlobalRulesTargetId | 'all' | null>(null)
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
  savingRef.current = saving
  busyTargetIdRef.current = busyTargetId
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
    if (!stateRef.current || savingRef.current || busyTargetIdRef.current !== null) {
      return
    }
    invalidatePendingLoads()
    const opGeneration = ++generationRef.current
    savingRef.current = true
    setSaving(true)
    try {
      const next = await saveGlobalRules(stableTarget, draftRef.current)
      if (!mountedRef.current || generationRef.current !== opGeneration) {
        return
      }
      setLoadError(null)
      applyLoadedState(next)
      toast.success(tRef.current('settings.globalRules.savedToast', 'Global rules saved'))
    } catch (error) {
      toastGlobalRulesError(
        error,
        tRef.current('settings.globalRules.saveFailed', 'Failed to save global rules.')
      )
    } finally {
      savingRef.current = false
      if (mountedRef.current) {
        setSaving(false)
      }
    }
  }, [applyLoadedState, invalidatePendingLoads, stableTarget])

  const { primaryTargets, otherTargets, linkableDetected } = useMemo(
    () => partitionGlobalRulesTargets(state?.targets ?? []),
    [state]
  )

  const { runLink, runUnlink, handleLinkAllDetected } = useGlobalRulesTargetActions({
    stableTarget,
    linkableDetected,
    mountedRef,
    generationRef,
    stateRef,
    draftRef,
    savingRef,
    busyTargetIdRef,
    tRef,
    setState,
    setBusyTargetId,
    setConflictTarget,
    invalidatePendingLoads,
    applyLoadedState
  })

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
