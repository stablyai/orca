import { useCallback, useRef, useState } from 'react'
import { useImmediateMutation } from './useImmediateMutation'

type PickOptions<T> = {
  /** Gets the whole list this pick leads to, and the list saved before it. */
  mutate: (next: T, saved: T) => Promise<unknown>
  onOptimistic?: (shown: T) => void
  onRevert?: (shown: T) => void
  onSuccess?: () => void
  onError?: (error: string) => void
  /** Once after the last pick, if any was saved: a reread before that would miss the rest. */
  onSaved?: () => void
  formatError?: (result: { error?: unknown; errorCode?: unknown }) => string
}

type PickQueue<T> = {
  saved: T
  waiting: ((list: T) => T)[]
  tail?: Promise<void>
  anySaved: boolean
}

export type QueuedPick<T> = (current: T, change: (list: T) => T, options: PickOptions<T>) => void

export function withPick(list: string[], value: string, picked: boolean): string[] {
  if (list.includes(value) === picked) {
    return list
  }
  return picked ? [...list, value] : list.filter((entry) => entry !== value)
}

/** Saves picks in a list one by one: each shows at once, a failed one takes back only itself. */
export function useQueuedPicks<T extends readonly unknown[]>() {
  const { run } = useImmediateMutation()
  const queueRef = useRef<PickQueue<T> | null>(null)
  const nextKeyRef = useRef(0)
  const [shown, setShown] = useState<T | null>(null)

  const pick = useCallback<QueuedPick<T>>(
    (current, change, options) => {
      const queue = queueRef.current ?? { saved: current, waiting: [], anySaved: false }
      queueRef.current = queue
      const previous = queue.tail
      const show = (display?: (list: T) => void): void => {
        let list = queue.saved
        for (const waiting of queue.waiting) {
          list = waiting(list)
        }
        setShown(list)
        display?.(list)
      }
      const finish = (): void => {
        if (queue.waiting.length > 0) {
          return
        }
        queueRef.current = null
        setShown(null)
        if (queue.anySaved) {
          options.onSaved?.()
        }
      }
      nextKeyRef.current += 1
      queue.tail = run(`pick-${nextKeyRef.current}`, {
        mutate: async () => {
          if (previous) {
            await previous
          }
          return options.mutate(change(queue.saved), queue.saved)
        },
        onOptimistic: () => {
          queue.waiting.push(change)
          show(options.onOptimistic)
        },
        onSuccess: () => {
          options.onSuccess?.()
          queue.saved = change(queue.saved)
          queue.anySaved = true
          queue.waiting.shift()
          finish()
        },
        onRevert: () => {
          queue.waiting.shift()
          show(options.onRevert)
          finish()
        },
        onError: options.onError,
        formatError: options.formatError
      })
    },
    [run]
  )

  /** `shown` is the list with the picks still being saved, or null when none is. */
  return { pick, shown }
}
