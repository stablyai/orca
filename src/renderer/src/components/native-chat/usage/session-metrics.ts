import { useEffect, useState } from 'react'

const WALL_CLOCK_TICK_MS = 60_000

export function formatSessionCost(costUsd: number): string {
  return `$${Math.max(0, costUsd).toFixed(3)}`
}

export function formatSessionWallClock(startedAtMs: number, nowMs = Date.now()): string {
  const totalSec = Math.max(0, Math.floor((nowMs - startedAtMs) / 1000))
  if (totalSec < 60) {
    return `${totalSec}s`
  }
  const totalMin = Math.floor(totalSec / 60)
  if (totalMin < 60) {
    return `${totalMin}m`
  }
  const hours = Math.floor(totalMin / 60)
  const mins = totalMin % 60
  return `${hours}h ${String(mins).padStart(2, '0')}m`
}

export function useSessionNow(enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!enabled) {
      return undefined
    }
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), WALL_CLOCK_TICK_MS)
    return () => clearInterval(timer)
  }, [enabled])
  return now
}
