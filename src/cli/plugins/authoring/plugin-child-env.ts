import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'

/** Agent config and session roots a plugin's own code must not read or rewrite. */
const HIDDEN_ENV = [
  'ANTHROPIC_CONFIG_DIR',
  'ANTIGRAVITY_APP_DATA_DIR',
  'ANTIGRAVITY_CONFIG_REL_DIR',
  'ANTIGRAVITY_GEMINI_DIR',
  'AUGMENT_CACHE_DIR',
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_SECURESTORAGE_CONFIG_DIR',
  'CLINE_DATA_DIR',
  'CLINE_DIR',
  'CLINE_SESSION_DATA_DIR',
  'CODEBUDDY_CONFIG_DIR',
  'CODEX_HOME',
  'CODEX_SQLITE_HOME',
  'COPILOT_HOME',
  'CURSOR_CONFIG_DIR',
  'DEVIN_HOME',
  'DSH_HOME',
  'FACTORY_HOME_OVERRIDE',
  'GEMINI_CLI_HOME',
  'GEMINI_DIR',
  'GEMINI_HOME',
  'GOOSE_PATH_ROOT',
  'GROK_HOME',
  'HERMES_HOME',
  'JCODE_HOME',
  'JETSKI_APP_DATA_DIR',
  'KIMI_CODE_HOME',
  'KIRO_HOME',
  'MIMOCODE_CONFIG_DIR',
  'MIMOCODE_HOME',
  'OMP_CODING_AGENT_DIR',
  'OPENCLAUDE_CONFIG_DIR',
  'OPENCLAW_STATE_DIR',
  'OPENCODE_CONFIG',
  'OPENCODE_CONFIG_DIR',
  'OPENCODE_DB',
  'PI_CODING_AGENT_DIR',
  'PI_CONFIG_DIR',
  'PRIME_AGENT_CODING_AGENT_DIR',
  'PRIME_AGENT_CODING_AGENT_SESSION_DIR',
  'PRIME_AGENT_SESSION_DIR',
  'QODERCN_CLI_HOME',
  'QODERCN_CONFIG_DIR',
  'QODER_CLI_HOME',
  'QODER_CONFIG_DIR',
  'QWEN_CLI_HOME',
  'QWEN_CONFIG_DIR',
  'QWEN_HOME',
  'VIBE_HOME',
  'ZCODE_CLI_SETTINGS_FILE',
  'ZCODE_CREDENTIAL_SECRET_FILE',
  'ZCODE_DATA_BASE_DIR',
  'ZCODE_PERSONAL_PROVIDER_CONFIG_FILE'
]

/** Windows env names are case-insensitive; POSIX ones are not. */
const envKey = (name: string): string => (process.platform === 'win32' ? name.toUpperCase() : name)

function windowsHomeParts(home: string): { HOMEDRIVE: string; HOMEPATH: string } {
  const root = parse(home).root
  return { HOMEDRIVE: root.replace(/[\\/]+$/, ''), HOMEPATH: home.slice(root.length - 1) }
}

export type PluginChildEnv = {
  /** The parent's environment, with every home and temp folder pointed at a throwaway folder. */
  env: NodeJS.ProcessEnv
  /** Removes the throwaway folder; call after the child exits. Never rejects. */
  cleanup: () => Promise<void>
}

/**
 * The environment for a `plugin check` / `plugin test` child: the plugin runs real code on this
 * machine, so its home, temp and agent-config roots are temporary. Left as inherited, a plugin
 * that reconciles an agent config from the stand-in host's empty storage rewrites the user's own.
 */
export async function createPluginChildEnv(
  base: NodeJS.ProcessEnv = process.env
): Promise<PluginChildEnv> {
  const root = await mkdtemp(join(tmpdir(), 'orca-plugin-env-'))
  const home = join(root, 'home')
  const temp = join(root, 'tmp')
  const folders = {
    APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    XDG_CACHE_HOME: join(home, '.cache'),
    XDG_STATE_HOME: join(home, '.local', 'state')
  }
  const isolated: Record<string, string> = {
    HOME: home,
    USERPROFILE: home,
    ...folders,
    TMPDIR: temp,
    TMP: temp,
    TEMP: temp,
    ...(process.platform === 'win32' ? windowsHomeParts(home) : {})
  }
  try {
    // Every folder a plugin may write into without creating it, as on a real machine.
    for (const dir of new Set([home, temp, ...Object.values(folders)])) {
      await mkdir(dir, { recursive: true })
    }
  } catch (error) {
    await rm(root, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
  const replaced = new Set(Object.keys(isolated).map(envKey))
  const hidden = new Set(HIDDEN_ENV.map(envKey))
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(base)) {
    const name = envKey(key)
    // Orca's own state and hook tokens stay out; callers set the few variables the child needs.
    if (value === undefined || replaced.has(name) || hidden.has(name) || name.startsWith('ORCA_')) {
      continue
    }
    env[key] = value
  }
  return {
    env: { ...env, ...isolated },
    // Best effort: a leftover temp folder must not turn a finished check into an error.
    cleanup: async () => {
      await rm(root, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined)
    }
  }
}
