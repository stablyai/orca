import { extractString } from '#shared/text/trimmed-string'
import { arrayValue } from '../../parsing/session-record-fields'

// Kiro V3 stores each session at <sessions>/<workspace-hash>/sess_<uuid>/session.json + messages.jsonl.
const KIRO_V3_MANIFEST_NAME = 'session.json'
const KIRO_V3_SESSION_DIR_PATTERN =
  /^sess_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UUID_DIR_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Extract the validated `sess_<uuid>` parent dir, splitting on both separators for Windows/WSL paths. */
export function kiroV3SessionDirName(filePath: string): string | null {
  const [dirName, fileName] = filePath.split(/[\\/]/).slice(-2)
  return fileName === KIRO_V3_MANIFEST_NAME && dirName && KIRO_V3_SESSION_DIR_PATTERN.test(dirName)
    ? dirName
    : null
}

export function isKiroV3SessionManifestPath(filePath: string): boolean {
  return kiroV3SessionDirName(filePath) !== null
}

/** Walk only `<workspace-hash>/sess_<uuid>/`, skipping `cli/`, UUID task dirs, and dot dirs. */
export function kiroV3SessionDirectoryPredicate(name: string, depth: number): boolean {
  if (depth === 0) {
    return name.toLowerCase() !== 'cli' && !name.startsWith('.') && !UUID_DIR_PATTERN.test(name)
  }
  return depth === 1 && KIRO_V3_SESSION_DIR_PATTERN.test(name)
}

/** V3 manifests store workspace paths in `workspacePaths` instead of the V2 `cwd` field. */
export function kiroV3ManifestCwd(manifest: Record<string, unknown>): string | null {
  return arrayValue(manifest.workspacePaths).map(extractString).find(Boolean) ?? null
}
