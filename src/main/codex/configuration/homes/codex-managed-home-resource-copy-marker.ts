import { digestFileContent } from '../../../filesystem/file-content-observation'
import {
  type BigIntStats,
  type Stats,
  mkdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  unlinkSync
} from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { parseWslUncPath, toLinuxPath } from '../../../../shared/file-access/wsl-paths'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import { codexHomeStateKey } from './codex-home-state'
import type { CodexPathObservation } from '../codex-path-observation'

// A recorded link must still point at its original source. A copied instruction must still match its digest.
function getResourceCopyMarkerPath(managedHomePath: string, entryName: string): string {
  return join(managedHomePath, '.orca-resource-copies', `${entryName}.json`)
}

function copyIdentity(stat: BigIntStats): string {
  if (!stat.ino) {
    throw new Error('Cannot identify the staged Codex resource')
  }
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`
}

export function markCopiedResource(
  managedHomePath: string,
  entryName: string,
  sourcePath: string,
  ownership?: { link: true } | { digest: string } | { stage: BigIntStats }
): BigIntStats | undefined {
  const stage = ownership && 'stage' in ownership ? ownership.stage : undefined
  const proof = stage ? { copyId: copyIdentity(stage) } : ownership
  const markerPath = getResourceCopyMarkerPath(managedHomePath, entryName)
  mkdirSync(dirname(markerPath), { recursive: true })
  writeFileAtomically(markerPath, `${JSON.stringify({ sourcePath, ...proof }, null, 2)}\n`, {
    mode: 0o600
  })
  return stage
}

type Marker = { sourcePath: string; link: boolean; digest?: string; copyId?: string }
type ResourceMarker = Marker | null | 'indeterminate'
export type CodexResourceCopyPaths = {
  sourcePath: string
  targetPath: string
  managedHomePath: string
  entryName: string
  observeSource: (path: string) => CodexPathObservation<Stats>
}
export type CodexResourceCopyOwnership = boolean | { digest: string } | null

export function resourceMarkerOwnsLink(marker: ResourceMarker, linkTarget: string): boolean {
  return (
    !!marker &&
    marker !== 'indeterminate' &&
    marker.link &&
    linkTargetsMatch(linkTarget, marker.sourcePath)
  )
}

export function assertResourceMigration(changing: boolean, complete: boolean): void {
  if (changing && !complete) {
    throw new Error('Cannot verify managed resources after a CODEX_HOME switch')
  }
}

export function requireResourceStats(observation: CodexPathObservation<BigIntStats>): BigIntStats {
  if (observation.kind !== 'present') {
    throw new Error('Cannot identify the staged or reserved Codex resource')
  }
  return observation.value
}

export function linkTargetsMatch(actualTarget: string, expectedTarget: string): boolean {
  const normalize = (target: string) =>
    process.platform === 'win32' ? target.replace(/^\\\\\?\\/, '').toLowerCase() : target
  return normalize(actualTarget) === normalize(expectedTarget)
}

export function legacyResourceLinkMatches(
  linkTarget: string,
  entryName: string,
  previousSourceKey?: string
): boolean {
  if (previousSourceKey === undefined || !isAbsolute(linkTarget)) {
    return false
  }
  const target = process.platform === 'win32' ? linkTarget.replace(/^\\\\\?\\/, '') : linkTarget
  const sourceHome = resolve(target, relative(entryName, '.'))
  return (
    codexHomeStateKey(sourceHome) === previousSourceKey &&
    linkTargetsMatch(linkTarget, join(sourceHome, entryName))
  )
}

function parseMarker(text: string): Marker | null {
  try {
    const parsed: unknown = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null
    }
    const sourcePath = 'sourcePath' in parsed ? parsed.sourcePath : null
    return typeof sourcePath === 'string'
      ? {
          sourcePath,
          link: 'link' in parsed && parsed.link === true,
          copyId:
            'copyId' in parsed && typeof parsed.copyId === 'string' ? parsed.copyId : undefined,
          digest:
            'digest' in parsed && typeof parsed.digest === 'string' ? parsed.digest : undefined
        }
      : null
  } catch {
    return null
  }
}

export function readResourceMarker(managedHomePath: string, entryName: string): ResourceMarker {
  try {
    return (
      parseMarker(readFileSync(getResourceCopyMarkerPath(managedHomePath, entryName), 'utf-8')) ??
      'indeterminate'
    )
  } catch (error) {
    return isDefinitiveAbsence(error) ? null : 'indeterminate'
  }
}

/** The source an Orca fallback copy mirrors; null when the entry is a link or the user's own. */
export async function readCopiedResourceSource(
  managedHomePath: string,
  entryName: string
): Promise<string | null> {
  const text = await readFile(getResourceCopyMarkerPath(managedHomePath, entryName), 'utf-8').catch(
    () => null
  )
  const marker = text === null ? null : parseMarker(text)
  return marker && !marker.link ? marker.sourcePath : null
}

export function clearCopiedResourceMarker(managedHomePath: string, entryName: string): void {
  // Malformed marker directories must not block resource repair or Codex launch.
  rmSync(getResourceCopyMarkerPath(managedHomePath, entryName), {
    recursive: true,
    force: true
  })
}

export function removeResourceEntry(
  targetPath: string,
  reservation?: {
    expected: BigIntStats
    observeTarget: () => CodexPathObservation<BigIntStats>
  }
): boolean {
  if (reservation) {
    const current = reservation.observeTarget()
    const expected = reservation.expected
    if (current.kind === 'absent') {
      return true
    }
    if (
      current.kind !== 'present' ||
      !expected.ino ||
      current.value.dev !== expected.dev ||
      current.value.ino !== expected.ino ||
      current.value.birthtimeNs !== expected.birthtimeNs
    ) {
      return false
    }
  } else {
    try {
      unlinkSync(targetPath)
      return true
    } catch {
      if (process.platform !== 'win32') {
        return false
      }
    }
  }
  try {
    rmdirSync(targetPath)
    return true
  } catch {
    return false
  }
}

export function targetIsOwnedFallbackCopy(
  paths: CodexResourceCopyPaths,
  recorded: ResourceMarker,
  target: BigIntStats,
  previousSourceKey?: string
): CodexResourceCopyOwnership {
  const { targetPath, entryName, sourcePath } = paths
  if (recorded === 'indeterminate') {
    return null
  }
  const marketplace = entryName === join('.tmp', 'bundled-marketplaces')
  if (!recorded || recorded.link) {
    return marketplace ? null : false
  }
  try {
    if (entryName === 'AGENTS.md') {
      if (!target.isFile()) {
        return false
      }
      const sameSource = isSameCopySource(recorded.sourcePath, sourcePath)
      const original = sameSource ? sourcePath : recorded.sourcePath
      if (!recorded.digest) {
        if (!sameSource && !legacyResourceLinkMatches(original, entryName, previousSourceKey)) {
          return null
        }
        const source = paths.observeSource(original)
        if (source.kind !== 'present' || !source.value.isFile()) {
          return null
        }
      }
      const files = recorded.digest ? [targetPath] : [targetPath, original]
      const [digest, originalDigest] = files.map((path) => digestFileContent(readFileSync(path)))
      if (recorded.digest) {
        return digest === recorded.digest ? { digest } : false
      }
      return digest === originalDigest ? { digest } : null
    }
    return null
  } catch {
    return null
  }
}

// Copies a Windows-side pass made in a WSL home recorded the distro file by its \\wsl$ or drive spelling.
function isSameCopySource(recorded: string, sourcePath: string): boolean {
  if (recorded === sourcePath) {
    return true
  }
  return (
    process.platform !== 'win32' &&
    (parseWslUncPath(recorded)?.linuxPath ?? toLinuxPath(recorded)) === sourcePath
  )
}
