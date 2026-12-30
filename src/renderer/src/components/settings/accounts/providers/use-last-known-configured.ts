import { useEffect, useState } from 'react'

const KEY = 'orca.accounts.configured.v1:'

function readRemembered(place: string): boolean {
  try {
    return localStorage.getItem(KEY + place) === '1'
  } catch {
    return false
  }
}

function remember(place: string, configured: boolean): void {
  try {
    if (configured) {
      localStorage.setItem(KEY + place, '1')
    } else {
      localStorage.removeItem(KEY + place)
    }
  } catch {
    // Storage unavailable: each launch waits for the host's answer.
  }
}

/** Whether a provider belongs in the main list. Until its host has answered, the last answer from
 *  `place` counts, so the provider doesn't move up a few seconds after each launch. */
export function useLastKnownConfigured(
  place: string,
  configured: boolean,
  answered: boolean
): boolean {
  const [remembered] = useState(() => readRemembered(place))
  useEffect(() => {
    if (answered) {
      remember(place, configured)
    }
  }, [answered, configured, place])
  return configured || (!answered && remembered)
}
