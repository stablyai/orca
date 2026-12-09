import { useEffect, useEffectEvent, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store/index'

type PendingAutoGenerate = { id: number; targetKey: string }
let pendingAutoGenerate: PendingAutoGenerate | null = null
let nextAutoGenerateId = 0
let clearOnNavigationUnsub: (() => void) | null = null
const autoGenerateListeners = new Set<() => void>()
const mountedTargetCounts = new Map<string, number>()

function stopNavigationWatcher(): void {
  clearOnNavigationUnsub?.()
  clearOnNavigationUnsub = null
}

function clearPendingAutoGenerate(): void {
  pendingAutoGenerate = null
  stopNavigationWatcher()
}

export function requestMobileQrAutoGenerate(targetKey: string): void {
  pendingAutoGenerate = { id: ++nextAutoGenerateId, targetKey }
  stopNavigationWatcher()
  // Clear unconsumed requests if Settings closes or navigates away even if the target pane never mounted.
  let sawSettingsOpen = useAppStore.getState().activeView === 'settings'
  clearOnNavigationUnsub = useAppStore.subscribe((state) => {
    if (!pendingAutoGenerate) {
      stopNavigationWatcher()
      return
    }
    if (state.activeView === 'settings') {
      sawSettingsOpen = true
      if (state.settingsNavigationTarget && state.settingsNavigationTarget.pane !== 'mobile') {
        clearPendingAutoGenerate()
      }
      return
    }
    if (sawSettingsOpen) {
      clearPendingAutoGenerate()
    }
  })
  autoGenerateListeners.forEach((listener) => listener())
}

function subscribeAutoGenerate(listener: () => void): () => void {
  autoGenerateListeners.add(listener)
  return () => autoGenerateListeners.delete(listener)
}

export function useAutoGenerateMobileQr(
  targetKey: string,
  ready: boolean,
  generate: () => void
): void {
  const pending = useSyncExternalStore(
    subscribeAutoGenerate,
    () => pendingAutoGenerate,
    () => null
  )
  const fire = useEffectEvent(generate)
  useEffect(() => {
    mountedTargetCounts.set(targetKey, (mountedTargetCounts.get(targetKey) ?? 0) + 1)
    return () => {
      const next = (mountedTargetCounts.get(targetKey) ?? 1) - 1
      if (next <= 0) {
        mountedTargetCounts.delete(targetKey)
      } else {
        mountedTargetCounts.set(targetKey, next)
      }
      // Clear unconsumed requests on real unmount (Settings closed / host switched), while surviving StrictMode remounts.
      const idAtUnmount =
        pendingAutoGenerate?.targetKey === targetKey ? pendingAutoGenerate.id : null
      if (idAtUnmount !== null) {
        queueMicrotask(() => {
          if (!mountedTargetCounts.has(targetKey) && pendingAutoGenerate?.id === idAtUnmount) {
            clearPendingAutoGenerate()
          }
        })
      }
    }
  }, [targetKey])
  useEffect(() => {
    if (!ready || !pending || pending.targetKey !== targetKey) {
      return
    }
    // Atomic module-level consumption prevents duplicate generation under React StrictMode.
    if (pendingAutoGenerate?.id !== pending.id) {
      return
    }
    clearPendingAutoGenerate()
    fire()
  }, [pending, ready, targetKey])
}
