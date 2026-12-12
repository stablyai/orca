import { useEffect } from 'react'

export function useUsageObservation(observe: () => () => void, enabled = true): void {
  useEffect(() => (enabled ? observe() : undefined), [enabled, observe])
}
