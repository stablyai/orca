import { useCallback, type MutableRefObject } from 'react'
import { toast } from 'sonner'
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
import { toastGlobalRulesError } from './global-rules-controller-helpers'

type TranslateFn = (key: string, defaultValue: string, options?: Record<string, unknown>) => string

export function useGlobalRulesTargetActions(args: {
  stableTarget: RuntimeClientTarget
  linkableDetected: readonly GlobalRulesTargetState[]
  mountedRef: MutableRefObject<boolean>
  generationRef: MutableRefObject<number>
  stateRef: MutableRefObject<GlobalRulesState | null>
  draftRef: MutableRefObject<string>
  savingRef: MutableRefObject<boolean>
  busyTargetIdRef: MutableRefObject<GlobalRulesTargetId | 'all' | null>
  tRef: MutableRefObject<TranslateFn>
  setState: (next: GlobalRulesState) => void
  setBusyTargetId: (next: GlobalRulesTargetId | 'all' | null) => void
  setConflictTarget: (next: GlobalRulesTargetState | null) => void
  invalidatePendingLoads: () => void
  applyLoadedState: (next: GlobalRulesState, preserveDirtyDraft?: boolean) => void
}) {
  const {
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
  } = args

  const beginTargetOp = useCallback(
    (id: GlobalRulesTargetId | 'all'): number | null => {
      if (savingRef.current || busyTargetIdRef.current !== null) {
        return null
      }
      invalidatePendingLoads()
      const opGeneration = ++generationRef.current
      busyTargetIdRef.current = id
      setBusyTargetId(id)
      return opGeneration
    },
    [busyTargetIdRef, generationRef, invalidatePendingLoads, savingRef, setBusyTargetId]
  )

  const finishTargetOp = useCallback(() => {
    busyTargetIdRef.current = null
    if (mountedRef.current) {
      setBusyTargetId(null)
    }
  }, [busyTargetIdRef, mountedRef, setBusyTargetId])

  const runLink = useCallback(
    async (row: GlobalRulesTargetState, onConflict: GlobalRulesConflictResolution = 'refuse') => {
      const opGeneration = beginTargetOp(row.id)
      if (opGeneration === null) {
        return
      }
      try {
        if (
          onConflict === 'import-and-replace' &&
          stateRef.current !== null &&
          draftRef.current !== stateRef.current.content
        ) {
          const saved = await saveGlobalRules(stableTarget, draftRef.current)
          if (!mountedRef.current || generationRef.current !== opGeneration) {
            return
          }
          stateRef.current = saved
          setState(saved)
        }
        const result = await linkGlobalRulesTarget(stableTarget, row.id, onConflict)
        if (!mountedRef.current || generationRef.current !== opGeneration) {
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
        toastGlobalRulesError(
          error,
          tRef.current('settings.globalRules.linkFailed', 'Could not link {{agent}}.', {
            agent: row.displayName
          })
        )
        try {
          const refreshed = await readGlobalRules(stableTarget)
          if (mountedRef.current && generationRef.current === opGeneration) {
            applyLoadedState(refreshed, true)
          }
        } catch {
          // Keep the original link error visible if refreshing canonical state also fails.
        }
      } finally {
        finishTargetOp()
      }
    },
    [
      applyLoadedState,
      beginTargetOp,
      draftRef,
      finishTargetOp,
      generationRef,
      mountedRef,
      setConflictTarget,
      setState,
      stableTarget,
      stateRef,
      tRef
    ]
  )

  const runUnlink = useCallback(
    async (row: GlobalRulesTargetState) => {
      const opGeneration = beginTargetOp(row.id)
      if (opGeneration === null) {
        return
      }
      try {
        const result = await unlinkGlobalRulesTarget(stableTarget, row.id)
        if (!mountedRef.current || generationRef.current !== opGeneration) {
          return
        }
        applyLoadedState(result.state, true)
        toast.success(
          tRef.current('settings.globalRules.unlinkedToast', 'Unlinked {{agent}}', {
            agent: row.displayName
          })
        )
      } catch (error) {
        toastGlobalRulesError(
          error,
          tRef.current('settings.globalRules.unlinkFailed', 'Could not unlink {{agent}}.', {
            agent: row.displayName
          })
        )
      } finally {
        finishTargetOp()
      }
    },
    [applyLoadedState, beginTargetOp, finishTargetOp, generationRef, mountedRef, stableTarget, tRef]
  )

  const handleLinkAllDetected = useCallback(async () => {
    if (linkableDetected.length === 0) {
      return
    }
    const opGeneration = beginTargetOp('all')
    if (opGeneration === null) {
      return
    }
    let latestState: GlobalRulesState | null = null
    let syncedCount = 0
    try {
      for (const row of linkableDetected) {
        const result = await linkGlobalRulesTarget(stableTarget, row.id, 'refuse')
        latestState = result.state
        syncedCount += 1
      }
      if (mountedRef.current && latestState && generationRef.current === opGeneration) {
        applyLoadedState(latestState, true)
        toast.success(
          tRef.current('settings.globalRules.syncedAllToast', 'Synced {{count}} agents', {
            count: syncedCount,
            defaultValue_one: 'Synced {{count}} agent'
          })
        )
      }
    } catch (error) {
      if (mountedRef.current && latestState && generationRef.current === opGeneration) {
        applyLoadedState(latestState, true)
      }
      toastGlobalRulesError(
        error,
        tRef.current('settings.globalRules.syncAllFailed', 'Some agents could not be synced.')
      )
    } finally {
      finishTargetOp()
    }
  }, [
    applyLoadedState,
    beginTargetOp,
    finishTargetOp,
    generationRef,
    linkableDetected,
    mountedRef,
    stableTarget,
    tRef
  ])

  return { runLink, runUnlink, handleLinkAllDetected }
}
