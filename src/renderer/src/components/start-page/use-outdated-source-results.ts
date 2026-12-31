import { useEffect, useState } from 'react'
import type { SmartWorkspaceNameFieldController } from '../new-workspace/name-field/use-smart-workspace-name-field-controller'

/** `outdated` while the rows still answer an earlier search; `searching` once that takes a while. */
export function useOutdatedSourceResults({
  rows,
  value,
  debouncedQuery,
  loading
}: Pick<SmartWorkspaceNameFieldController, 'rows' | 'value' | 'debouncedQuery' | 'loading'>): {
  outdated: boolean
  searching: boolean
} {
  const shown = rows.map((row) => row.value).join('\n')
  const [earlier, setEarlier] = useState<string | null>(null)
  const waiting = value.trim() !== debouncedQuery.trim()
  if (waiting && earlier !== shown) {
    setEarlier(shown)
  }
  const outdated = rows.length > 0 && (waiting || (loading && earlier === shown))
  const [late, setLate] = useState(false)
  useEffect(() => {
    if (!outdated) {
      return
    }
    const timer = setTimeout(() => setLate(true), 200)
    return () => {
      clearTimeout(timer)
      setLate(false)
    }
  }, [outdated])
  return { outdated, searching: outdated && late }
}
