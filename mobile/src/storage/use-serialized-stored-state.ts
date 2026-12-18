import { useCallback, useRef, useState } from 'react'

export type StoredWriteQueue<T> = { pending?: { value: T; done: Promise<void> } }

// Serialize optimistic saves; refresh must not overwrite pending choices, and rejected writes must reconcile to storage.
export function useSerializedStoredState<T>(
  initial: T | (() => T),
  load: () => Promise<T>,
  save: (value: T) => Promise<void>,
  sharedQueue?: StoredWriteQueue<T>
) {
  const localQueue = useRef<StoredWriteQueue<T>>({})
  const [value, setValue] = useState<T>(sharedQueue?.pending ? sharedQueue.pending.value : initial)
  const writeSeqRef = useRef(0)
  const pendingWritesRef = useRef(0)

  const refresh = useCallback(() => {
    const refreshSeq = writeSeqRef.current
    const pending = (sharedQueue ?? localQueue.current).pending
    void (pending ? pending.done.then(load) : load()).then((stored) => {
      if (pendingWritesRef.current > 0 || refreshSeq !== writeSeqRef.current) {
        return
      }
      setValue(stored)
    })
  }, [load, sharedQueue])

  const persist = useCallback(
    (next: T) => {
      writeSeqRef.current += 1
      pendingWritesRef.current += 1
      const queue = sharedQueue ?? localQueue.current
      const chain: Promise<void> = (queue.pending?.done ?? Promise.resolve())
        .then(() => save(next))
        .then(
          () => false,
          () => true
        )
        .then((refused) => {
          if (queue.pending?.done === chain) {
            delete queue.pending
          }
          pendingWritesRef.current -= 1
          // Read back refused writes only once queued writes no longer own the screen, or the read could undo newer optimism.
          if (refused && pendingWritesRef.current === 0) {
            refresh()
          }
        })
      queue.pending = { value: next, done: chain }
    },
    [sharedQueue, refresh, save]
  )

  // External writes invalidate refreshes started before they landed.
  const adoptStored = useCallback((stored: T) => {
    writeSeqRef.current += 1
    setValue(stored)
  }, [])

  return { value, setValue, persist, refresh, adoptStored }
}
