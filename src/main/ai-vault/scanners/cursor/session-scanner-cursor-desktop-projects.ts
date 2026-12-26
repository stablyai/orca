import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cursorWorkspaceSlug } from '../../../../shared/agent-launch/cursor-workspace-slug'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { resolveAbsoluteDirOverride } from '../../../../shared/file-access/absolute-dir-override'
import { readEnvironmentVariable } from '../../../../shared/shell/launch/environment-overlay'
import { extractString } from '../../../../shared/text/trimmed-string'
import { readJsonObjectIfExists } from '../../discovery/session-json-file'
import { waitForAiVaultScan } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import type { AiVaultScanOptions } from '../../session-scanner-types'

export type CursorDesktopProjectRoots = Pick<
  AiVaultScanOptions,
  'cursorProjectsDir' | 'cursorWorkspaceStorageDir' | 'platform'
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

/** Default Cursor Desktop workspaceStorage path on macOS, Windows, and Linux. */
export function defaultCursorWorkspaceStorageDir(
  platform: NodeJS.Platform = process.platform,
  homeDir: string = homedir(),
  env: NodeJS.ProcessEnv = process.env
): string {
  if (platform === 'darwin') {
    return posix.join(
      homeDir,
      'Library',
      'Application Support',
      'Cursor',
      'User',
      'workspaceStorage'
    )
  }
  if (platform === 'win32') {
    const appData = resolveAbsoluteDirOverride(
      readEnvironmentVariable(env, 'APPDATA', 'win32'),
      win32.join(homeDir, 'AppData', 'Roaming'),
      'win32'
    )
    return win32.join(appData, 'Cursor', 'User', 'workspaceStorage')
  }
  const configHome = resolveAbsoluteDirOverride(
    env.XDG_CONFIG_HOME,
    posix.join(homeDir, '.config'),
    platform
  )
  return posix.join(configHome, 'Cursor', 'User', 'workspaceStorage')
}

function stripTrailingSeparators(value: string, platform: NodeJS.Platform): string {
  const root = (platform === 'win32' ? win32 : posix).parse(value).root
  const stripped = platform === 'win32' ? value.replace(/[\\/]+$/, '') : value.replace(/\/+$/, '')
  return stripped.length < root.length ? root : stripped
}

function normalizeWorkspaceFolder(folder: string, platform: NodeJS.Platform): string {
  const trimmed = stripTrailingSeparators(folder, platform)
  return platform === 'win32'
    ? trimmed.replace(/^[a-z](?=:[/\\])/, (drive) => drive.toUpperCase())
    : trimmed
}

function caseKey(value: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? value.toLowerCase() : value
}

function extractProjectSlug(
  transcriptPath: string,
  projectsRoot: string,
  platform: NodeJS.Platform
): string | null {
  const root = stripTrailingSeparators(projectsRoot, platform)
  const normalizedRoot = platform === 'win32' ? root.replace(/\\/g, '/') : root
  const normalizedPath = platform === 'win32' ? transcriptPath.replace(/\\/g, '/') : transcriptPath
  const prefix = normalizedRoot.endsWith('/') ? normalizedRoot : `${normalizedRoot}/`
  if (!caseKey(normalizedPath, platform).startsWith(caseKey(prefix, platform))) {
    return null
  }
  const [slug, transcriptDir] = normalizedPath.slice(prefix.length).split('/')
  return slug && transcriptDir === CURSOR_TRANSCRIPTS_DIR ? slug : null
}

/** Local Cursor Desktop records the project folder for transcripts without a cwd. */
export function createCursorDesktopProjectResolver(roots: CursorDesktopProjectRoots) {
  const platform = roots.platform ?? process.platform
  const storageDir = roots.cursorWorkspaceStorageDir ?? defaultCursorWorkspaceStorageDir(platform)
  const projectsRoot = roots.cursorProjectsDir ?? DEFAULT_CURSOR_PROJECTS_DIR
  let folderBySlug: Promise<Map<string, string | null>> | undefined
  return async (transcriptPath: string, signal?: AbortSignal): Promise<string | null> => {
    const slug = extractProjectSlug(transcriptPath, projectsRoot, platform)
    if (!slug) {
      return null
    }
    folderBySlug ??= readCursorDesktopProjectIndex(storageDir, platform, signal)
    return (await waitForAiVaultScan(folderBySlug, signal)).get(caseKey(slug, platform)) ?? null
  }
}

async function readCursorDesktopProjectIndex(
  storageDir: string,
  platform: NodeJS.Platform,
  signal?: AbortSignal
): Promise<Map<string, string | null>> {
  // A storage dir is named by a hash of its folder and never rewrites workspace.json, so only
  // added or removed dirs, which bump the root's mtime, change the index.
  const signature = await stat(storageDir).then(
    (rootStat) => String(rootStat.mtimeMs),
    () => 'missing'
  )
  const cacheKey = `${platform}\0${storageDir}`
  const cached = cursorDesktopProjectIndexCache.get(cacheKey)
  if (cached?.signature === signature) {
    return cached.folderBySlug
  }
  if (signature === 'missing') {
    const empty = new Map<string, string | null>()
    cursorDesktopProjectIndexCache.set(cacheKey, { signature, folderBySlug: empty })
    return empty
  }
  const entries = await readdir(storageDir, { withFileTypes: true }).catch(() => null)
  if (!entries) {
    return new Map()
  }
  const names = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  const folders = await mapWithConcurrency(names, WORKSPACE_RECORD_READ_CONCURRENCY, (name) =>
    readWorkspaceFolder(join(storageDir, name, 'workspace.json'), platform, signal)
  )
  const folderBySlug = new Map<string, string | null>()
  for (const folder of folders) {
    if (!folder) {
      continue
    }
    // Deleted folders still count: a hyphen in one name can collide with a separator in another.
    const slug = caseKey(cursorWorkspaceSlug(folder), platform)
    const existing = folderBySlug.get(slug)
    if (existing === undefined) {
      folderBySlug.set(slug, folder)
    } else if (existing !== null && caseKey(existing, platform) !== caseKey(folder, platform)) {
      folderBySlug.set(slug, null)
    }
  }
  cursorDesktopProjectIndexCache.set(cacheKey, { signature, folderBySlug })
  return folderBySlug
}

async function readWorkspaceFolder(
  recordPath: string,
  platform: NodeJS.Platform,
  signal?: AbortSignal
): Promise<string | null> {
  const folder = extractString((await readJsonObjectIfExists(recordPath, signal))?.folder)
  if (!folder) {
    return null
  }
  try {
    return normalizeWorkspaceFolder(
      fileURLToPath(folder, { windows: platform === 'win32' }),
      platform
    )
  } catch {
    return null
  }
}
