import { useEffect, useEffectEvent, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store/index'

type PendingAutoGenerate = { id: number; targetKey: string }
let pendingAutoGenerate: PendingAutoGenerate | null = null
let nextAutoGenerateId = 0
let clearOnNavigationUnsub: (() => void) | null = null
let deferredMobilePairingUnsub: (() => void) | null = null
let mobilePairingOpenSeq = 0
let mountedMobilePairingBridgeCount = 0
const autoGenerateListeners = new Set<() => void>()
const mountedTargetCounts = new Map<string, number>()

function clearDeferredMobilePairing(): void {
  deferredMobilePairingUnsub?.()
  deferredMobilePairingUnsub = null
}

function openMobilePairingFromMain(environmentId?: string, resumedSeq?: number): void {
  clearDeferredMobilePairing()
  const seq = resumedSeq ?? ++mobilePairingOpenSeq
  const store = useAppStore.getState()
  const requested = environmentId?.trim()
  if (
    requested &&
    requested !== 'local' &&
    !store.runtimeEnvironmentCatalogSettled &&
    store.runtimeEnvironments.length === 0
  ) {
    if (mountedMobilePairingBridgeCount <= 0) {
      return
    }
    let sawSettingsOpen = store.activeView === 'settings'
    deferredMobilePairingUnsub = useAppStore.subscribe((state) => {
      if (seq !== mobilePairingOpenSeq || mountedMobilePairingBridgeCount <= 0) {
        clearDeferredMobilePairing()
        return
      }
      if (state.activeView === 'settings') {
        sawSettingsOpen = true
      } else if (sawSettingsOpen) {
        clearDeferredMobilePairing()
        return
      }
      if (state.runtimeEnvironmentCatalogSettled || state.runtimeEnvironments.length > 0) {
        clearDeferredMobilePairing()
        openMobilePairingFromMain(environmentId, seq)
      }
    })
    return
  }
  let matched: string | null = null
  if (requested && requested !== 'local') {
    const exactId = store.runtimeEnvironments.find((env) => env.id === requested)
    if (exactId) {
      matched = exactId.id
    } else {
      const normalized = requested.normalize('NFKC').toLocaleLowerCase()
      const nameMatches = store.runtimeEnvironments.filter(
        (env) => env.name.normalize('NFKC').trim().toLocaleLowerCase() === normalized
      )
      matched = nameMatches.length === 1 ? nameMatches[0].id : requested
    }
  }
  requestMobileQrAutoGenerate(matched ?? 'local')
  store.openSettingsTarget({
    pane: 'mobile',
    repoId: null,
    hostScope: matched ? { kind: 'environment', environmentId: matched } : { kind: 'local' }
  })
  store.openSettingsPage()
}

export function registerMobilePairingIpcBridge(unsubs: (() => void)[]): void {
  mountedMobilePairingBridgeCount += 1
  unsubs.push(() => {
    mountedMobilePairingBridgeCount = Math.max(0, mountedMobilePairingBridgeCount - 1)
    queueMicrotask(() => {
      if (mountedMobilePairingBridgeCount === 0) {
        clearDeferredMobilePairing()
      }
    })
  })
  const consumePending = (): void => {
    const pullSeq = mobilePairingOpenSeq
    const pending = window.api.ui.consumePendingOpenMobilePairing?.()
    if (pending && typeof pending.then === 'function') {
      void pending
        .then((item) => {
          if (item && pullSeq === mobilePairingOpenSeq && mountedMobilePairingBridgeCount > 0) {
            openMobilePairingFromMain(item.environmentId)
          }
        })
        .catch(() => {})
    }
  }
  const unsubscribe = window.api.ui.onOpenMobilePairing?.(({ environmentId }) => {
    if (window.api.ui.consumePendingOpenMobilePairing) {
      consumePending()
    } else {
      openMobilePairingFromMain(environmentId)
    }
  })
  if (unsubscribe) {
    unsubs.push(unsubscribe)
  }
  consumePending()
}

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
