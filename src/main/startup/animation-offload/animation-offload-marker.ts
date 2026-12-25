import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'

/** Chromium features are fixed before the settings Store loads, so the last known choice is kept in a tiny file. */

export const ANIMATION_OFFLOAD_MARKER_FILE = 'animation-offload.json'
const MARKER_SCHEME_VERSION = 1

export type AnimationOffloadMarker = {
  /** The setting is per profile, but this file isn't. */
  enabledProfiles: readonly string[]
  /** App version whose GPU process crashed repeatedly while animations were offloaded. */
  pausedVersion?: string
}

const DISABLED: AnimationOffloadMarker = { enabledProfiles: [] }

function markerPath(userDataPath: string): string {
  return join(userDataPath, ANIMATION_OFFLOAD_MARKER_FILE)
}

/** Synchronous because Chromium's features must be set before `ready`. */
export function readAnimationOffloadMarkerAtLaunch(userDataPath: string): AnimationOffloadMarker {
  try {
    return parseMarker(readFileSync(markerPath(userDataPath), 'utf-8'))
  } catch {
    return DISABLED
  }
}

export async function readAnimationOffloadMarker(
  userDataPath: string
): Promise<AnimationOffloadMarker> {
  try {
    return parseMarker(await readFile(markerPath(userDataPath), 'utf-8'))
  } catch {
    return DISABLED
  }
}

/** Anything unknown means off. */
function parseMarker(text: string): AnimationOffloadMarker {
  const parsed: unknown = JSON.parse(text)
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('schemeVersion' in parsed && parsed.schemeVersion === MARKER_SCHEME_VERSION) ||
    !('enabledProfiles' in parsed && Array.isArray(parsed.enabledProfiles))
  ) {
    return DISABLED
  }
  return {
    enabledProfiles: parsed.enabledProfiles.filter((id) => typeof id === 'string'),
    ...('pausedVersion' in parsed && typeof parsed.pausedVersion === 'string'
      ? { pausedVersion: parsed.pausedVersion }
      : {})
  }
}

export async function writeAnimationOffloadMarker(
  userDataPath: string,
  marker: AnimationOffloadMarker
): Promise<void> {
  const targetPath = markerPath(userDataPath)
  await writeFileDurable(
    durableWriteTempPath(targetPath),
    targetPath,
    JSON.stringify({ schemeVersion: MARKER_SCHEME_VERSION, ...marker })
  )
}
