import { useCallback, useState } from 'react'

/**
 * A refresh one control asked for, and whether that one still runs. Give the list's pull its own,
 * so only a pull opens its spinner; the bar's line shows every other read.
 */
export function useAskedRefresh(
  refresh: () => Promise<unknown>
): readonly [running: boolean, run: () => void] {
  const [running, setRunning] = useState(false)
  const run = useCallback(() => {
    const done = () => setRunning(false)
    setRunning(true)
    void refresh().then(done, done)
  }, [refresh])
  return [running, run]
}
