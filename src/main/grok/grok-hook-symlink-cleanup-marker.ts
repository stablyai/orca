import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { realpath, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'

type GrokConfigMarker = {
  realPath: string
  mtimeMs: number
  ctimeMs: number
  ino: number
  size: number
  contentsHash: string
}

export const GROK_SYMLINK_CLEANUP_MARKER_SUFFIX = '.orca-cleaned-symlink'

type MarkerKind = 'symlink' | 'explicit_enable'

function markerPath(configPath: string, kind: MarkerKind): string {
  // A settings change must not write to the agent's home before a terminal opens.
  return kind === 'explicit_enable'
    ? join(getAppEnvironment().getPath('userData'), 'grok-hook-enable.json')
    : `${configPath}${GROK_SYMLINK_CLEANUP_MARKER_SUFFIX}`
}

function hash(contents: string): string {
  return createHash('sha256').update(contents).digest('hex')
}

export async function recordGrokConfigMarker(
  configPath: string,
  contents: string,
  kind: MarkerKind
): Promise<void> {
  const realPath = await realpath(configPath)
  const stats = await stat(realPath)
  const marker: GrokConfigMarker = {
    realPath,
    mtimeMs: stats.mtimeMs,
    ctimeMs: stats.ctimeMs,
    ino: stats.ino,
    size: stats.size,
    contentsHash: hash(contents)
  }
  await writeFile(markerPath(configPath, kind), `${JSON.stringify(marker)}\n`, {
    encoding: 'utf8',
    mode: 0o600
  })
}

export function matchesGrokConfigMarker(
  configPath: string,
  contents: string,
  kind: MarkerKind
): boolean {
  try {
    const marker = JSON.parse(
      readFileSync(markerPath(configPath, kind), 'utf8')
    ) as Partial<GrokConfigMarker>
    const realPath = realpathSync(configPath)
    const stats = statSync(realPath)
    return (
      marker.realPath === realPath &&
      marker.mtimeMs === stats.mtimeMs &&
      (marker.ctimeMs === undefined || marker.ctimeMs === stats.ctimeMs) &&
      (marker.ino === undefined || marker.ino === stats.ino) &&
      marker.size === stats.size &&
      marker.contentsHash === hash(contents)
    )
  } catch {
    return false
  }
}

export function clearGrokConfigMarker(configPath: string, kind: MarkerKind): void {
  rmSync(markerPath(configPath, kind), { force: true })
}
