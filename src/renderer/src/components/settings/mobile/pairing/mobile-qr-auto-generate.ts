import { useEffect, useEffectEvent, useSyncExternalStore } from 'react'

type PendingAutoGenerate = { id: number; targetKey: string }
let pendingAutoGenerate: PendingAutoGenerate | null = null
let nextAutoGenerateId = 0
const autoGenerateListeners = new Set<() => void>()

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
