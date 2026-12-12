import { realpath, stat } from 'node:fs/promises'
import { readAgentAccessFile } from './agent-access-settings-reader'
import { codexSystemConfigPath } from './codex-system-config-path'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { isRecord } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import { parseTomlKeyPath } from '../../codex/configuration/toml/config-toml-key-path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { CODEX_ACCESS_ENV_KEYS } from './project-agent-access-environment'

const AUTH_CONFIG_ROOTS = new Set([
  'model_provider',
  'model_providers',
  'profile',
  'profiles',
  'project_root_markers',
  'cli_auth_credentials_store'
])

const CLI_VALUE_OPTIONS = new Set([
  '-c',
  '--config',
  '-p',
  '--profile',
  '-m',
  '--model',
  '-C',
  '--cd',
  '-i',
  '--image',
  '-a',
  '--ask-for-approval',
  '-s',
  '--sandbox',
  '--enable',
  '--disable',
  '--add-dir',
  '--local-provider',
  '--remote',
  '--remote-auth-token-env'
])

function usesExecApiKey(args: readonly string[]): boolean {
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]
    if (token === '--') {
      return false
    }
    if (!token.startsWith('-')) {
      return token === 'exec' || token === 'e' || token === 'review'
    }
    if (CLI_VALUE_OPTIONS.has(token)) {
      index += 1
    }
  }
  return false
}

function environmentOverridesAccount(
  env: Readonly<NodeJS.ProcessEnv>,
  args: readonly string[]
): boolean {
  return CODEX_ACCESS_ENV_KEYS.some((key) => {
    if (key === 'CODEX_API_KEY' && !usesExecApiKey(args)) {
      return false
    }
    const value = env[key]
    return key === 'OPENAI_FEDERATION_RULE_ID' || key === 'OPENAI_IDENTITY_TOKEN_FILE'
      ? value !== undefined
      : typeof value === 'string' && value.trim() !== ''
  })
}

function mergeConfig(
  base: Record<string, unknown>,
  overlay: Record<string, unknown>
): Record<string, unknown> {
  const overrides = Object.entries(overlay).map(([key, value]) => {
    const prior = Object.hasOwn(base, key) ? base[key] : undefined
    return [key, isRecord(value) && isRecord(prior) ? mergeConfig(prior, value) : value]
  })
  return { ...base, ...Object.fromEntries(overrides) }
}

function configOverride(text: string): Record<string, unknown> {
  const key = parseTomlKeyPath(text)
  if (!key || text[key.end] !== '=') {
    throw new Error('unverifiable config override')
  }
  if (!AUTH_CONFIG_ROOTS.has(key.segments[0])) {
    return {}
  }
  try {
    return parseToml(text)
  } catch {
    // Codex treats a value that is not TOML as a literal string.
    return key.segments.reduceRight<Record<string, unknown>>(
      (nested, segment, index) =>
        Object.fromEntries([
          [segment, index === key.segments.length - 1 ? text.slice(key.end + 1).trim() : nested]
        ]),
      {}
    )
  }
}

async function readConfig(path: string): Promise<Record<string, unknown> | null> {
  try {
    return parseToml(await readAgentAccessFile(path))
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

function overridesSubscriptionProvider(config: Record<string, unknown>): boolean {
  if (
    config.cli_auth_credentials_store !== undefined &&
    config.cli_auth_credentials_store !== 'file'
  ) {
    return true
  }
  const { model_provider: selected = 'openai', model_providers: providers } = config
  if (selected !== 'openai') {
    return true
  }
  if (!isRecord(providers)) {
    return providers !== undefined
  }
  const provider = providers[selected]
  if (!isRecord(provider)) {
    return provider !== undefined
  }
  return (
    ['env_key', 'experimental_bearer_token', 'auth'].some((key) => Object.hasOwn(provider, key)) ||
    provider.requires_openai_auth === false
  )
}

// Trust can disable a nearer file override while an ancestor's non-file store still applies.
async function projectMayOverrideStore(
  cwd: string,
  home: string,
  markers: unknown = ['.git']
): Promise<boolean> {
  if (
    !Array.isArray(markers) ||
    markers.some((name) => typeof name !== 'string' || /[/\\]/.test(name))
  ) {
    return true
  }
  const directories = [await realpath(cwd)]
  if (markers.length) {
    let current = directories[0]
    search: while (true) {
      for (const marker of markers) {
        try {
          const path = join(current, marker)
          const metadata = await stat(path)
          // Codex ignores an empty .git directory. Linked worktrees have a .git file instead.
          if (marker === '.git' && metadata.isDirectory()) {
            await stat(join(path, 'HEAD'))
          }
          break search
        } catch (error) {
          if (!isDefinitiveAbsence(error)) {
            throw error
          }
        }
      }
      if (dirname(current) === current) {
        directories.length = 1
        break
      }
      current = dirname(current)
      directories.push(current)
    }
  }
  const accountHome = await realpath(home)
  for (const dir of directories) {
    // Codex skips the account layer even when a project's .codex links to that home.
    const folder = await realpath(join(dir, '.codex')).catch((error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return null
      }
      throw error
    })
    if (!folder || folder === accountHome) {
      continue
    }
    const project = await readConfig(join(folder, 'config.toml'))
    const store = project?.cli_auth_credentials_store
    if (store !== undefined && store !== 'file') {
      return true
    }
  }
  return false
}

/** Saved subscription identity cannot establish ownership of a custom provider credential. */
export async function codexSettingsOverrideAccount(
  env: Readonly<NodeJS.ProcessEnv>,
  args: readonly string[] = [],
  cwd?: string
): Promise<boolean> {
  if (environmentOverridesAccount(env, args)) {
    return true
  }
  try {
    const home = env.CODEX_HOME ?? join(env.HOME ?? homedir(), '.codex')
    const system = (await readConfig(await codexSystemConfigPath())) ?? {}
    const base = mergeConfig(system, (await readConfig(join(home, 'config.toml'))) ?? {})
    let overlay: Record<string, unknown> = {}
    for (let index = 0; index < args.length; index += 1) {
      const token = args[index]
      if (token === '--') {
        break
      }
      if (
        token === '--oss' ||
        token.startsWith('--local-provider') ||
        token === '--remote' ||
        token.startsWith('--remote=') ||
        token === '--remote-auth-token-env' ||
        token.startsWith('--remote-auth-token-env=')
      ) {
        return true
      }
      const config =
        token === '-c' || token === '--config'
          ? args[++index]
          : token.startsWith('--config=')
            ? token.slice('--config='.length)
            : /^-c./.test(token)
              ? token.slice(token[2] === '=' ? 3 : 2)
              : undefined
      if (config !== undefined) {
        overlay = mergeConfig(overlay, configOverride(config))
      } else if (token === '-c' || token === '--config') {
        return true
      }
      const profile =
        token === '-p' || token === '--profile'
          ? args[++index]
          : token.startsWith('--profile=')
            ? token.slice('--profile='.length)
            : /^-p./.test(token)
              ? token.slice(token[2] === '=' ? 3 : 2)
              : undefined
      if (profile !== undefined) {
        overlay.profile = profile
      } else if (token === '-p' || token === '--profile') {
        return true
      }
    }
    const profile = overlay.profile ?? base.profile
    let selected: Record<string, unknown> = {}
    if (profile !== undefined) {
      if (typeof profile !== 'string' || !/^[A-Za-z0-9_-]+$/.test(profile)) {
        return true
      }
      const profiles = mergeConfig(base, overlay).profiles
      const legacy = isRecord(profiles) ? profiles[profile] : undefined
      const file = await readConfig(join(home, `${profile}.config.toml`))
      if (!file && !isRecord(legacy)) {
        return true
      }
      selected = mergeConfig(isRecord(legacy) ? legacy : {}, file ?? {})
    }
    const effective = mergeConfig(mergeConfig(base, selected), overlay)
    return (
      overridesSubscriptionProvider(effective) ||
      (cwd !== undefined &&
        overlay.cli_auth_credentials_store !== 'file' &&
        (await projectMayOverrideStore(cwd, home, effective.project_root_markers)))
    )
  } catch {
    return true
  }
}
