import { projectMayOverrideStore, readCodexAccountConfig } from './codex-account-config-files'
import { codexSystemConfigPath } from './codex-system-config-path'
import { codexManagedAccountSettings } from './codex-managed-account-settings'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { isRecord } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import { parseTomlKeyPath } from '../../codex/configuration/toml/config-toml-key-path'
import { CODEX_ACCESS_ENV_KEYS } from './project-agent-access-environment'

const AUTH_CONFIG_ROOTS = new Set([
  'model_provider',
  'model_providers',
  'profile',
  'profiles',
  'projects',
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

function firstSubcommand(args: readonly string[]): string | undefined {
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]
    if (token === '--') {
      return undefined
    }
    if (!token.startsWith('-')) {
      return token
    }
    if (CLI_VALUE_OPTIONS.has(token)) {
      index += 1
    }
  }
  return undefined
}

function environmentOverridesAccount(
  env: Readonly<NodeJS.ProcessEnv>,
  usesExecApiKey: boolean
): boolean {
  return CODEX_ACCESS_ENV_KEYS.some((key) => {
    if (key === 'CODEX_API_KEY' && !usesExecApiKey) {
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

function overridesManagedAccount(config: Record<string, unknown>): boolean {
  // Managed profile and remote configuration selection differ across supported CLI builds.
  if (config.profile !== undefined || config.config_server !== undefined) {
    return true
  }
  const { profiles } = config
  return (
    overridesSubscriptionProvider(config) ||
    (profiles !== undefined &&
      (!isRecord(profiles) ||
        Object.values(profiles).some(
          (profile) => !isRecord(profile) || overridesSubscriptionProvider(profile)
        )))
  )
}

/** Saved subscription identity cannot establish ownership of a custom provider credential. */
export async function codexSettingsOverrideAccount(
  env: Readonly<NodeJS.ProcessEnv>,
  args: readonly string[] = [],
  cwd?: string
): Promise<boolean> {
  const command = firstSubcommand(args)
  const exec = command === 'exec' || command === 'e'
  if (environmentOverridesAccount(env, exec || command === 'review')) {
    return true
  }
  try {
    const home = env.CODEX_HOME ?? join(env.HOME ?? homedir(), '.codex')
    // Managed requirements can override CLI flags; older builds do not let a file requirement relax other stores.
    const managed = await codexManagedAccountSettings(home)
    if (managed.some(overridesManagedAccount)) {
      return true
    }
    let ignoreUser = false
    let overlay: Record<string, unknown> = {}
    for (let index = 0; index < args.length; index += 1) {
      const token = args[index]
      if (token === '--') {
        break
      }
      if (token === '--ignore-user-config') {
        if (!exec || CLI_VALUE_OPTIONS.has(args[index - 1])) {
          return true
        }
        ignoreUser = true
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
    const system = (await readCodexAccountConfig(await codexSystemConfigPath())) ?? {}
    // Exec still authenticates in CODEX_HOME when it suppresses the user and profile files.
    const user = ignoreUser ? {} : ((await readCodexAccountConfig(join(home, 'config.toml'))) ?? {})
    const base = mergeConfig(system, user)
    const profile = overlay.profile ?? base.profile
    let selected: Record<string, unknown> = {}
    if (profile !== undefined) {
      if (typeof profile !== 'string' || !/^[A-Za-z0-9_-]+$/.test(profile)) {
        return true
      }
      const profiles = mergeConfig(base, overlay).profiles
      const legacy = isRecord(profiles) ? profiles[profile] : undefined
      const file = ignoreUser
        ? null
        : await readCodexAccountConfig(join(home, `${profile}.config.toml`))
      if (!ignoreUser && !file && !isRecord(legacy)) {
        return true
      }
      if (ignoreUser && legacy !== undefined) {
        // A system profile may still be selected independently of the skipped user files.
        return true
      }
      selected = mergeConfig(isRecord(legacy) ? legacy : {}, file ?? {})
    }
    const effective = mergeConfig(mergeConfig(base, selected), overlay)
    // Profile, command and managed trust overrides can enable a layer disabled by the user.
    const userProjects =
      profile === undefined &&
      overlay.projects === undefined &&
      !managed.some(
        (layer) => layer.projects !== undefined || layer.project_root_markers !== undefined
      )
        ? user.projects
        : undefined
    // A trusted thread config cannot prove that the app-server replaced its authenticated store.
    if (overridesSubscriptionProvider(effective)) {
      return true
    }
    if (cwd === undefined || overlay.cli_auth_credentials_store === 'file') {
      return false
    }
    // Newer loaders apply managed discovery settings before searching for the project root.
    for (const layer of managed) {
      if (
        layer.project_root_markers !== undefined &&
        (await projectMayOverrideStore(cwd, home, layer.project_root_markers))
      ) {
        return true
      }
    }
    return await projectMayOverrideStore(cwd, home, effective.project_root_markers, userProjects)
  } catch {
    return true
  }
}
