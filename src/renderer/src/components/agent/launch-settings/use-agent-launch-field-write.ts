import { useRef, useState } from 'react'

export function useAgentLaunchFieldWrite(): {
  pending: boolean
  /** Resolves to whether the save ran and succeeded; a repeat of the last queued value is skipped. */
  write: (value: string, save: () => void | Promise<void>, onSaved?: () => void) => Promise<boolean>
} {
  const tail = useRef<Promise<void> | null>(null)
  // Why: only a repeat of the newest queued value is redundant; an older value queued again
  // (e.g. Undo after Reset) must still land after the writes queued since.
  const lastQueued = useRef<string | null>(null)
  const [pending, setPending] = useState(false)
  const write = (
    value: string,
    save: () => void | Promise<void>,
    onSaved?: () => void
  ): Promise<boolean> => {
    if (tail.current && lastQueued.current === value) {
      return Promise.resolve(false)
    }
    const result = tail.current ? tail.current.then(save) : save()
    if (!result) {
      onSaved?.()
      return Promise.resolve(true)
    }
    lastQueued.current = value
    setPending(true)
    const saved = result.then(
      () => true,
      () => false
    )
    const completion: Promise<void> = saved.then((ok) => {
      if (tail.current === completion) {
        if (ok) {
          onSaved?.()
        }
        tail.current = null
        lastQueued.current = null
        setPending(false)
      }
    })
    tail.current = completion
    return saved
  }
  return { pending, write }
}
