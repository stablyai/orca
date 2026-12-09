import { useEffect, useEffectEvent, useSyncExternalStore } from 'react'

type PendingAutoGenerate = { id: number; targetKey: string }
let pendingAutoGenerate: PendingAutoGenerate | null = null
let nextAutoGenerateId = 0
const autoGenerateListeners = new Set<() => void>()
const mountedTargetCounts = new Map<string, number>()

export function requestMobileQrAutoGenerate(targetKey: string): void {
  pendingAutoGenerate = { id: ++nextAutoGenerateId, targetKey }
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
            pendingAutoGenerate = null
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
    pendingAutoGenerate = null
    fire()
  }, [pending, ready, targetKey])
}
