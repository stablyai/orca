import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cursorWorkspaceSlug } from '../../../../shared/agent-launch/cursor-workspace-slug'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { extractString } from '../../../../shared/text/trimmed-string'
import { readJsonObjectIfExists } from '../../discovery/session-json-file'
import { waitForAiVaultScan } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import type { AiVaultScanOptions } from '../../session-scanner-types'

export type CursorDesktopProjectRoots = Pick<
  AiVaultScanOptions,
  'cursorProjectsDir' | 'cursorWorkspaceStorageDir'
>

type CursorDesktopProjectIndex = {
  signature: string
  // null marks a slug two or more distinct folders encode to.
  folderBySlug: Map<string, string | null>
}

export const DEFAULT_CURSOR_PROJECTS_DIR = join(homedir(), '.cursor', 'projects')
export const CURSOR_TRANSCRIPTS_DIR = 'agent-transcripts'
const WORKSPACE_RECORD_READ_CONCURRENCY = 16
// Bound retained indexes as custom storage roots change.
const cursorDesktopProjectIndexCache = new BoundedMap<string, CursorDesktopProjectIndex>({
  maxEntries: 8
})

/** Local Cursor Desktop records the project folder for transcripts without a cwd. */
export function createCursorDesktopProjectResolver(roots: CursorDesktopProjectRoots) {
  const storageDir =
    roots.cursorWorkspaceStorageDir ??
    (process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Application Support', 'Cursor', 'User', 'workspaceStorage')
      : null)
  const projectsPrefix = (roots.cursorProjectsDir ?? DEFAULT_CURSOR_PROJECTS_DIR) + sep
  let folderBySlug: Promise<Map<string, string | null>> | undefined
  return async (transcriptPath: string, signal?: AbortSignal): Promise<string | null> => {
    if (!storageDir || !transcriptPath.startsWith(projectsPrefix)) {
      return null
    }
    const [slug, transcriptDir] = transcriptPath.slice(projectsPrefix.length).split(sep)
    if (!slug || transcriptDir !== CURSOR_TRANSCRIPTS_DIR) {
      return null
    }
    folderBySlug ??= readCursorDesktopProjectIndex(storageDir, signal)
    return (await waitForAiVaultScan(folderBySlug, signal)).get(slug) ?? null
  }
}

async function readCursorDesktopProjectIndex(
  storageDir: string,
  signal?: AbortSignal
): Promise<Map<string, string | null>> {
  // A storage dir is named by a hash of its folder and never rewrites workspace.json, so only
  // added or removed dirs, which bump the root's mtime, change the index.
  const signature = await stat(storageDir).then(
    (rootStat) => String(rootStat.mtimeMs),
    () => 'missing'
  )
  const cached = cursorDesktopProjectIndexCache.get(storageDir)
  if (cached?.signature === signature) {
    return cached.folderBySlug
  }
  const names = (await readdir(storageDir, { withFileTypes: true }).catch(() => []))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
  const folders = await mapWithConcurrency(names, WORKSPACE_RECORD_READ_CONCURRENCY, (name) =>
    readWorkspaceFolder(join(storageDir, name, 'workspace.json'), signal)
  )
  const folderBySlug = new Map<string, string | null>()
  for (const folder of folders) {
    if (!folder) {
      continue
    }
    // Deleted folders still count: a hyphen in one name can collide with a separator in another.
    const slug = cursorWorkspaceSlug(folder)
    if (folderBySlug.get(slug) !== folder) {
      folderBySlug.set(slug, folderBySlug.has(slug) ? null : folder)
    }
  }
  cursorDesktopProjectIndexCache.set(storageDir, { signature, folderBySlug })
  return folderBySlug
}

async function readWorkspaceFolder(
  recordPath: string,
  signal?: AbortSignal
): Promise<string | null> {
  const folder = extractString((await readJsonObjectIfExists(recordPath, signal))?.folder)
  if (!folder) {
    return null
  }
  try {
    return fileURLToPath(folder)
  } catch {
    return null
  }
}
