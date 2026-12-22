import { useRef, useState } from 'react'

/** Shows the latest edit until its write settles, so a quick second edit builds on the first
 *  instead of on the value saved before it. An edit shows only on the `scope` (host) it was
 *  written to, so switching host never edits one host's list from another's. */
export function usePendingSettingValue<T>(
  stored: T,
  write: (value: T) => Promise<void>,
  scope: string
): [T, (value: T) => void] {
  const [pending, setPending] = useState<{ value: T; scope: string } | null>(null)
  const latest = useRef(0)
  const edit = (value: T): void => {
    const id = ++latest.current
    setPending({ value, scope })
    void write(value).finally(() => {
      if (id === latest.current) {
        setPending(null)
      }
    })
  }
  return [pending?.scope === scope ? pending.value : stored, edit]
}
