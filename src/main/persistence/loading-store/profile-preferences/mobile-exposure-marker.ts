import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { PersistedMobileClientTabSelections } from '../../../../shared/orca-profiles/persisted-state-types'
import { writeFileDurableSync } from '../../../filesystem/durable-file-write'

/** Worktrees per client whose first exposure may not have reached the profile state yet. */
export type ExposureMarker = Record<string, string[]>

const FILE_NAME = 'mobile-exposure-marker.json'

export function markerOf(selections: PersistedMobileClientTabSelections): ExposureMarker {
  return Object.fromEntries(
    Object.entries(selections).map(([clientId, byWorktree]) => [clientId, Object.keys(byWorktree)])
  )
}

/** The marker keeping only what `selections` still holds, so a removed client or worktree is not restored. */
export function pruneMarker(
  marker: ExposureMarker,
  selections: PersistedMobileClientTabSelections
): ExposureMarker {
  return Object.fromEntries(
    Object.entries(marker).flatMap(([clientId, worktreeIds]) => {
      const kept = worktreeIds.filter((id) => selections[clientId]?.[id])
      return kept.length > 0 ? [[clientId, kept]] : []
    })
  )
}

/** Throws when the marker cannot be made durable: the caller must then refuse the exposure. */
export function writeMarker(dataFile: string, marker: ExposureMarker): void {
  const file = join(dirname(dataFile), FILE_NAME)
  writeFileDurableSync(`${file}.tmp`, file, JSON.stringify(marker))
}

// One read at startup, before any exposure can be shown.
export function readMarker(dataFile: string): ExposureMarker {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(dirname(dataFile), FILE_NAME), 'utf8'))
    if (!parsed || typeof parsed !== 'object') {
      return {}
    }
    return Object.fromEntries(
      Object.entries(parsed).flatMap(([clientId, ids]) =>
        Array.isArray(ids) ? [[clientId, ids.filter((id) => typeof id === 'string')]] : []
      )
    )
  } catch {
    return {}
  }
}
