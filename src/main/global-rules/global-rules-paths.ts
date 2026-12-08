import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import type { GlobalRulesTargetId } from '../../shared/global-rules/global-rules-types'

const CANONICAL_DIR_NAME = '.agents'
const CANONICAL_FILE_NAME = 'AGENTS.md'
const BACKUP_DIR_NAME = '.orca-rule-backups'
const MANIFEST_FILE_NAME = '.orca-rule-links.json'

function pathApi(platform: NodeJS.Platform): typeof posix | typeof win32 {
  return platform === 'win32' ? win32 : posix
}

function trimmedEnv(env: Readonly<Record<string, string | undefined>>, key: string): string | null {
  const value = env[key]?.trim()
  return value && value.length > 0 ? value : null
}

function resolveEnvDir(value: string, homeDir: string, platform: NodeJS.Platform): string {
  const api = pathApi(platform)
  if (value === '~') {
    return homeDir
  }
  if (value.startsWith('~/') || (platform === 'win32' && value.startsWith('~\\'))) {
    return api.join(homeDir, value.slice(2))
  }
  return api.isAbsolute(value) ? value : api.resolve(homeDir, value)
}

function resolveXdgConfigHome(
  homeDir: string,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform
): string {
  const api = pathApi(platform)
  const xdg = trimmedEnv(env, 'XDG_CONFIG_HOME')
  if (xdg) {
    return resolveEnvDir(xdg, homeDir, platform)
  }
  const envHome = platform === 'win32' ? trimmedEnv(env, 'USERPROFILE') : trimmedEnv(env, 'HOME')
  return api.join(envHome || homeDir, '.config')
}

export function resolveCanonicalGlobalRulesPath(
  homeDir: string = homedir(),
  platform: NodeJS.Platform = process.platform
): string {
  return pathApi(platform).join(homeDir, CANONICAL_DIR_NAME, CANONICAL_FILE_NAME)
}

export function resolveGlobalRulesBackupDir(
  homeDir: string = homedir(),
  platform: NodeJS.Platform = process.platform
): string {
  return pathApi(platform).join(homeDir, CANONICAL_DIR_NAME, BACKUP_DIR_NAME)
}

export function resolveGlobalRulesManifestPath(
  homeDir: string = homedir(),
  platform: NodeJS.Platform = process.platform
): string {
  return pathApi(platform).join(homeDir, CANONICAL_DIR_NAME, MANIFEST_FILE_NAME)
}

export function resolveGlobalRulesTargetPath(
  targetId: GlobalRulesTargetId,
  homeDir: string = homedir(),
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform
): string {
  const api = pathApi(platform)
  switch (targetId) {
    case 'claude': {
      const override = trimmedEnv(env, 'CLAUDE_CONFIG_DIR')
      const base = override
        ? resolveEnvDir(override, homeDir, platform)
        : api.join(homeDir, '.claude')
      return api.join(base, 'CLAUDE.md')
    }
    case 'codex': {
      const override = trimmedEnv(env, 'CODEX_HOME')
      const base = override
        ? resolveEnvDir(override, homeDir, platform)
        : api.join(homeDir, '.codex')
      return api.join(base, 'AGENTS.md')
    }
    case 'gemini':
      return api.join(homeDir, '.gemini', 'GEMINI.md')
    case 'opencode': {
      const override = trimmedEnv(env, 'OPENCODE_CONFIG_DIR')
      const base = override
        ? resolveEnvDir(override, homeDir, platform)
        : api.join(resolveXdgConfigHome(homeDir, env, platform), 'opencode')
      return api.join(base, 'AGENTS.md')
    }
    case 'copilot': {
      const override = trimmedEnv(env, 'COPILOT_HOME')
      const base = override
        ? resolveEnvDir(override, homeDir, platform)
        : api.join(homeDir, '.copilot')
      return api.join(base, 'copilot-instructions.md')
    }
    case 'qwen-code':
      return api.join(homeDir, '.qwen', 'QWEN.md')
    case 'droid':
      return api.join(homeDir, '.factory', 'AGENTS.md')
    case 'amp':
      return api.join(resolveXdgConfigHome(homeDir, env, platform), 'amp', 'AGENTS.md')
    case 'pi': {
      const override = trimmedEnv(env, 'PI_CODING_AGENT_DIR')
      const base = override
        ? resolveEnvDir(override, homeDir, platform)
        : api.join(homeDir, '.pi', 'agent')
      return api.join(base, 'AGENTS.md')
    }
    case 'goose':
      return api.join(resolveXdgConfigHome(homeDir, env, platform), 'goose', '.goosehints')
  }
}

function normalizeDisplayPath(
  filePath: string,
  platform: NodeJS.Platform = process.platform
): string {
  if (platform === 'win32') {
    return win32
      .resolve(filePath)
      .replace(/^\\\\\?\\/, '')
      .replace(/[\\/]+$/, '')
  }
  return posix.resolve(filePath).replace(/\/+$/, '') || '/'
}

export function normalizeComparablePath(
  filePath: string,
  platform: NodeJS.Platform = process.platform
): string {
  const normalized = normalizeDisplayPath(filePath, platform)
  return platform === 'win32' ? normalized.toLowerCase() : normalized
}

export function pathsEqual(
  left: string,
  right: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  return normalizeComparablePath(left, platform) === normalizeComparablePath(right, platform)
}

export function collapseHomeDisplayPath(
  filePath: string,
  homeDir: string = homedir(),
  platform: NodeJS.Platform = process.platform
): string {
  const displayHome = normalizeDisplayPath(homeDir, platform)
  const displayPath = normalizeDisplayPath(filePath, platform)
  const normalizedHome = platform === 'win32' ? displayHome.toLowerCase() : displayHome
  const normalizedPath = platform === 'win32' ? displayPath.toLowerCase() : displayPath
  if (normalizedPath === normalizedHome) {
    return '~'
  }
  const sep = platform === 'win32' ? '\\' : '/'
  const prefix = normalizedHome.endsWith(sep) ? normalizedHome : `${normalizedHome}${sep}`
  if (normalizedPath.startsWith(prefix)) {
    const relativePart = displayPath.slice(displayHome.length).replace(/\\/g, '/')
    return relativePart.startsWith('/') ? `~${relativePart}` : `~/${relativePart}`
  }
  return filePath
}

export function buildBackupFilePath(
  backupDir: string,
  targetId: GlobalRulesTargetId,
  now: Date = new Date(),
  suffix: string = randomBytes(4).toString('hex')
): string {
  const stamp = now.toISOString().replace(/[:.]/g, '-')
  return join(backupDir, `${targetId}-${stamp}-${suffix}.md`)
}
