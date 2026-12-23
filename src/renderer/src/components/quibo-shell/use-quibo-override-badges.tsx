import type React from 'react'
import { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { QuiboOverridesBadge } from './QuiboSecretRow'

/** Orca's list takes no badge from outside, so each one goes beside the name in its row. */
export function useQuiboOverrideBadges(
  list: HTMLElement | null,
  names: readonly string[]
): React.ReactNode {
  const [labels, setLabels] = useState<readonly HTMLElement[]>([])
  const key = names.join('\n')
  useLayoutEffect(() => {
    const wanted = new Set(key.split('\n').filter(Boolean))
    if (!list) {
      return
    }
    const find = (): void => {
      const found = [
        ...list.querySelectorAll<HTMLElement>('[data-settings-row] span.font-mono[title]')
      ].flatMap(({ title, parentElement }) =>
        wanted.has(title) && parentElement ? [parentElement] : []
      )
      setLabels((current) =>
        current.length === found.length && current.every((label, at) => label === found[at])
          ? current
          : found
      )
    }
    const observer = new MutationObserver(find)
    observer.observe(list, { childList: true, subtree: true })
    find()
    return () => observer.disconnect()
  }, [list, key])
  return labels.map((label, index) => createPortal(<QuiboOverridesBadge />, label, `${index}`))
}
