import { useRef, useState } from 'react'

/** Shows the latest edit until its write settles, so a quick second edit builds on the first
 *  instead of on the value saved before it. Each `scope` (host) keeps its own pending edit, so
 *  switching host never shows or loses another host's. */
export function usePendingSettingValue<T>(
  stored: T,
  write: (value: T) => Promise<void>,
  scope: string
): [T, (value: T) => void] {
  const [pending, setPending] = useState<ReadonlyMap<string, { value: T }>>(new Map())
  const latest = useRef(new Map<string, number>())
  const edit = (value: T): void => {
    const id = (latest.current.get(scope) ?? 0) + 1
    latest.current.set(scope, id)
    setPending((prev) => new Map(prev).set(scope, { value }))
    void write(value).finally(() => {
      if (latest.current.get(scope) === id) {
        setPending((prev) => {
          const next = new Map(prev)
          next.delete(scope)
          return next
        })
      }
    })
  }
  const shown = pending.get(scope)
  return [shown ? shown.value : stored, edit]
}
