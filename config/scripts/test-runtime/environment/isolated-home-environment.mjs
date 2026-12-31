import { mkdirSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { isCredentialLikeEnvName } from '../../../../src/shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-env.ts'
import { detachedDesktopSession } from './detached-desktop-session.mjs'

/** Variables that lead a test app to a real home, whatever HOME says. */
export const HOME_ENV_KEYS = new Set([
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'CODEX_HOME',
  'ORCA_CODEX_HOME',
  'ZCODE_DATA_BASE_DIR',
  'ZCODE_PERSONAL_PROVIDER_CONFIG_FILE',
  // Why: Orca's spawn hook writes Claude folder trust into the config this names.
  'CLAUDE_CONFIG_DIR',
  // Skill discovery and session scans follow these to the developer's real agent folders.
  'CODEBUDDY_CONFIG_DIR',
  'CLINE_DATA_DIR',
  'CLINE_DIR',
  'CLINE_SESSION_DATA_DIR',
  'COPILOT_HOME',
  'DEVIN_HOME',
  'DSH_HOME',
  'FACTORY_HOME_OVERRIDE',
  'GROK_HOME',
  'HERMES_HOME',
  'JCODE_HOME',
  'KIMI_CODE_HOME',
  'KIRO_HOME',
  'OMP_CODING_AGENT_DIR',
  'OMP_PROFILE',
  'OPENCLAUDE_CONFIG_DIR',
  'OPENCLAW_STATE_DIR',
  'OPENCODE_CONFIG_DIR',
  'OPENCODE_DB',
  'ORCA_OPENCODE_SOURCE_CONFIG_DIR',
  'PI_CODING_AGENT_DIR',
  'PI_CONFIG_DIR',
  'PI_PROFILE',
  'PRIME_AGENT_CODING_AGENT_DIR',
  'PRIME_AGENT_CODING_AGENT_SESSION_DIR',
  'PRIME_AGENT_SESSION_DIR',
  'QODER_CLI_HOME',
  'QODER_CONFIG_DIR',
  'QWEN_CLI_HOME',
  'QWEN_CONFIG_DIR',
  'QWEN_HOME',
  'ZCODE_SESSION_DB',
  'ZCODE_SESSION_DB_PATH',
  'ZCODE_STORAGE_DIR',
  // Agents such as OpenCode keep their login below these.
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'XDG_CACHE_HOME',
  'ORCA_E2E_USER_DATA_DIR',
  'ORCA_E2E_HOME_DIR',
  'ORCA_DISABLE_MACOS_LOGIN_SHELL',
  'ZDOTDIR',
  'ORCA_ORIG_ZDOTDIR',
  'BASH_ENV',
  'ENV'
])

// Git refuses to run when GIT_CONFIG_COUNT is set without its numbered keys.
const isCredential = (/** @type {string} */ name) =>
  isCredentialLikeEnvName(name) && !/^GIT_CONFIG_KEY_\d+$/i.test(name)

/**
 * The inherited environment without the developer's home, keys and tokens, on a home inside `parentDir`.
 * @param {NodeJS.ProcessEnv} env
 * @param {string} parentDir
 * @returns {Record<string, string> & { HOME: string }}
 */
export function isolatedHomeEnvironment(env, parentDir) {
  const requestedHome = path.join(parentDir, 'home')
  mkdirSync(requestedHome, { recursive: true, mode: 0o700 })
  // Canonicalize macOS symlinks/Windows 8.3 aliases like git or worktree path comparisons miss new rows.
  const home = realpathSync.native(requestedHome)
  // Create roaming AppData before Electron 43’s Windows home lookup, which otherwise crashes with 0xFFFF7003.
  if (process.platform === 'win32') {
    mkdirSync(path.join(home, 'AppData', 'Roaming'), { recursive: true })
    mkdirSync(path.join(home, 'AppData', 'Local'), { recursive: true })
  }
  const kept = Object.entries(env).flatMap(([key, value]) =>
    value === undefined || HOME_ENV_KEYS.has(key.toUpperCase()) || isCredential(key)
      ? []
      : [[key, value]]
  )
  return {
    ...Object.fromEntries(kept),
    ...detachedDesktopSession(env),
    HOME: home,
    USERPROFILE: home,
    // macOS login resets HOME to the native account before the shell starts.
    ...(process.platform === 'darwin' ? { ORCA_DISABLE_MACOS_LOGIN_SHELL: '1' } : {})
  }
}
