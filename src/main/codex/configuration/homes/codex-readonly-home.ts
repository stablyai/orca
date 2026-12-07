import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises'
import { join } from 'node:path'
import { rewriteRelativePathConfigValues } from '../settings/codex-config-path-reference-rewrite'
import { getOrcaUserDataPath } from './codex-home-paths'

const READONLY_CODEX_HOME_COPY_FILES = ['auth.json', 'config.toml', 'models_cache.json'] as const
const READONLY_CODEX_HOME_LINK_DIRS = ['sessions'] as const

function safeSessionDirName(sessionId: string): string {
  return sessionId.replace(/[^A-Za-z0-9._-]/g, '_')
}

async function copyFileFromSourceHome(
  sourceHomePath: string,
  name: (typeof READONLY_CODEX_HOME_COPY_FILES)[number],
  dest: string
): Promise<void> {
  // Always clear stale credentials/config from any prior account before checking the current source.
  await rm(dest, { force: true }).catch(() => undefined)
  const src = join(sourceHomePath, name)
  try {
    // Follow symlinks so symlinked config.toml/auth.json work while rules/ stays excluded.
    const info = await stat(src)
    if (!info.isFile()) {
      return
    }
    if (name === 'config.toml') {
      const raw = await readFile(src, 'utf8')
      const rewritten = rewriteRelativePathConfigValues(raw, sourceHomePath)
      await writeFile(dest, rewritten, { encoding: 'utf8', mode: 0o600 })
      if (process.platform !== 'win32') {
        await chmod(dest, 0o600).catch(() => undefined)
      }
      return
    }
    await copyFile(src, dest)
    if (name === 'auth.json' && process.platform !== 'win32') {
      await chmod(dest, 0o600).catch(() => undefined)
    }
  } catch {
    // Missing or unreadable optional home file.
  }
}

async function linkDirIfPresent(src: string, dest: string): Promise<void> {
  const destInfo = await lstat(dest).catch(() => null)
  // Preserve a real fallback sessions directory (created when symlink failed) so resumeThreadId keeps transcripts.
  if (destInfo?.isDirectory()) {
    return
  }
  if (destInfo) {
    await rm(dest, { recursive: true, force: true }).catch(() => undefined)
  }
  try {
    const srcInfo = await stat(src)
    if (!srcInfo.isDirectory()) {
      return
    }
  } catch {
    return
  }
  try {
    await symlink(src, dest, process.platform === 'win32' ? 'junction' : 'dir')
  } catch {
    // Linking sessions is best-effort; Codex creates a local sessions folder if unavailable.
  }
}

/**
 * Materialize an isolated `CODEX_HOME` for a `--readonly` worker that copies auth/config from
 * `sourceHomePath` (resolving symlinks and rewriting relative config.toml paths) while omitting
 * all `.rules` files so global/account allow rules cannot bypass Orca's approval allowlist.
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
      copyFileFromSourceHome(sourceHomePath, name, join(targetHome, name))
    )
  )
  await Promise.all(
    READONLY_CODEX_HOME_LINK_DIRS.map((name) =>
      linkDirIfPresent(join(sourceHomePath, name), join(targetHome, name))
    )
  )
  return targetHome
}
