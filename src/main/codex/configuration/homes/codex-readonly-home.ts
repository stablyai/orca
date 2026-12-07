import { copyFile, lstat, mkdir, readdir, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { getOrcaUserDataPath } from './codex-home-paths'

const READONLY_CODEX_HOME_COPY_FILES = ['auth.json', 'config.toml', 'models_cache.json'] as const
const READONLY_CODEX_HOME_LINK_DIRS = ['sessions'] as const

function safeSessionDirName(sessionId: string): string {
  return sessionId.replace(/[^A-Za-z0-9._-]/g, '_')
}

async function copyIfRegularFile(src: string, dest: string): Promise<void> {
  try {
    const info = await lstat(src)
    if (info.isFile()) {
      await copyFile(src, dest)
    }
  } catch {
    // Missing or unreadable optional home file.
  }
}

async function linkDirIfPresent(src: string, dest: string): Promise<void> {
  try {
    const info = await lstat(src)
    if (!info.isDirectory() && !info.isSymbolicLink()) {
      return
    }
  } catch {
    return
  }
  await rm(dest, { recursive: true, force: true }).catch(() => undefined)
  try {
    await symlink(src, dest, process.platform === 'win32' ? 'junction' : 'dir')
  } catch {
    // Linking sessions is best-effort; Codex creates a local sessions folder if unavailable.
  }
}

/**
 * Materialize an isolated `CODEX_HOME` for a `--readonly` worker that copies auth/config from
 * `sourceHomePath` but omits all `.rules` files so global/account allow rules cannot bypass
 * Orca's approval allowlist or Codex's read-only sandbox.
 */
export async function prepareReadOnlyCodexHome(
  sourceHomePath: string,
  sessionId: string,
  baseDir = join(getOrcaUserDataPath(), 'codex-readonly-homes')
): Promise<string> {
  const targetHome = join(baseDir, safeSessionDirName(sessionId))
  const rulesDir = join(targetHome, 'rules')
  await mkdir(rulesDir, { recursive: true })
  // Remove any leftover rules files in case this directory existed from an earlier run.
  const staleRules = await readdir(rulesDir).catch(() => [])
  await Promise.all(
    staleRules.map((entry) => rm(join(rulesDir, entry), { recursive: true, force: true }))
  )
  await Promise.all(
    READONLY_CODEX_HOME_COPY_FILES.map((name) =>
      copyIfRegularFile(join(sourceHomePath, name), join(targetHome, name))
    )
  )
  await Promise.all(
    READONLY_CODEX_HOME_LINK_DIRS.map((name) =>
      linkDirIfPresent(join(sourceHomePath, name), join(targetHome, name))
    )
  )
  return targetHome
}
