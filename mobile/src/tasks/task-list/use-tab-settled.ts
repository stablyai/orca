import { useEffect, useState } from 'react'

const SLOW_SOURCE_MS = 4_000

/**
 * Whether a tab's rows can show. Sources arrive together so none push rows in above the others, but a
 * slow one holds back the rest only so long; and once a tab has shown, one that joins late just adds its rows.
 */
export function useTabSettled(args: {
  tabKey: string
  live: boolean
  settled: boolean
  hasRows: boolean
}): boolean {
  const { tabKey, live, settled, hasRows } = args
  const [shownTab, setShownTab] = useState('')
  if (settled && live && shownTab !== tabKey) {
    setShownTab(tabKey)
  }
  const [waitedTab, setWaitedTab] = useState('')
  useEffect(() => {
    if (settled || !live) {
      return
    }
    const timer = setTimeout(() => setWaitedTab(tabKey), SLOW_SOURCE_MS)
    return () => clearTimeout(timer)
  }, [settled, live, tabKey])
  return settled || shownTab === tabKey || (waitedTab === tabKey && hasRows)
}
