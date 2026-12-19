import { useEffect, useRef } from 'react'
import {
  normalizePerforceSettings,
  type PerforceSettings
} from '../../../../shared/perforce/perforce-settings'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

let writesInFlight: Promise<unknown> = Promise.resolve()
let pendingWrites = 0
let lastRequested: PerforceSettings | null = null

/**
 * Settles once every Perforce settings save in flight has finished, with the settings the last
 * one asked for (null when none was in flight). A test of the connection waits for it, so it does
 * not run against the server the field showed before the save landed.
 */
export async function perforceSettingsWritesSettled(): Promise<PerforceSettings | null> {
  if (pendingWrites === 0) {
    return null
  }
  let settled: Promise<unknown>
  do {
    settled = writesInFlight
    await settled
  } while (settled !== writesInFlight)
  return lastRequested
}

/**
 * Saves one Perforce setting at a time. Each save builds on the previous one, not on the last
 * render, so a second control committed before the store catches up cannot restore an old value.
 */
export function usePerforceSettingsUpdate(
  stored: GlobalSettings['perforce'],
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
): (patch: Partial<PerforceSettings>) => Promise<void> {
  const latest = useRef(normalizePerforceSettings(stored))
  useEffect(() => {
    latest.current = normalizePerforceSettings(stored)
  }, [stored])
  return (patch) => {
    latest.current = { ...latest.current, ...patch }
    lastRequested = latest.current
    pendingWrites += 1
    const write = Promise.resolve(updateSettings({ perforce: latest.current }))
      .catch(() => {})
      .finally(() => {
        pendingWrites -= 1
      })
    writesInFlight = Promise.all([writesInFlight, write])
    return write
  }
}
