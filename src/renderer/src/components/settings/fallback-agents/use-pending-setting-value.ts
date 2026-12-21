import { useRef, useState } from 'react'

/** Shows the latest edit until its write settles, so a quick second edit builds on the first
 *  instead of on the value saved before it. */
export function usePendingSettingValue<T>(
  stored: T,
  write: (value: T) => Promise<void>
): [T, (value: T) => void] {
  const [pending, setPending] = useState<{ value: T } | null>(null)
  const latest = useRef(0)
  const edit = (value: T): void => {
    const id = ++latest.current
    setPending({ value })
    void write(value).finally(() => {
      if (id === latest.current) {
        setPending(null)
      }
    })
  }
  return [pending ? pending.value : stored, edit]
}
