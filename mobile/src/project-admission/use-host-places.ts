import { useEffect, useState } from 'react'
import { readHostPlaces, type HostPlaces } from './project-admission-operations'
import type { ProjectAdmissionHost } from './use-project-admission-hosts'
import { errorMessage } from '../../../src/shared/errors/error-message'

/**
 * Each computer's home and default parent, read once a Clone or New repository view needs them and kept for
 * the flow (one entry per computer it offers). A failure belongs to its computer: switching away hides it, and
 * coming back to the view reads again.
 */
export function useHostPlaces(
  host: ProjectAdmissionHost | null,
  needed: boolean
): { hostPlaces: HostPlaces | null; placesError: string | null } {
  const [places, setPlaces] = useState<ReadonlyMap<string, HostPlaces>>(() => new Map())
  const [failure, setFailure] = useState<{ key: string; error: string } | null>(null)
  useEffect(() => {
    if (!needed || !host || places.has(host.key)) {
      return
    }
    let live = true
    setFailure(null)
    readHostPlaces(host).then(
      (read) => live && setPlaces((known) => new Map(known).set(host.key, read)),
      (error: unknown) => live && setFailure({ key: host.key, error: errorMessage(error) })
    )
    return () => {
      live = false
    }
  }, [host, needed, places])
  return {
    hostPlaces: host ? (places.get(host.key) ?? null) : null,
    placesError: failure && failure.key === host?.key ? failure.error : null
  }
}
