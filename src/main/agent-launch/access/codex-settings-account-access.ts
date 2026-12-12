import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { isRecord } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import { parseTomlKeyPath } from '../../codex/configuration/toml/config-toml-key-path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'

const AUTH_CONFIG_ROOTS = new Set(['model_provider', 'model_providers', 'profile', 'profiles'])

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
    return parseToml(await readFile(path, 'utf8'))
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

function overridesSubscriptionProvider(config: Record<string, unknown>): boolean {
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

/** Saved subscription identity cannot establish ownership of a custom provider credential. */
export async function codexSettingsOverrideAccount(
  env: Readonly<NodeJS.ProcessEnv>,
  args: readonly string[] = []
): Promise<boolean> {
  try {
    const home = env.CODEX_HOME ?? join(env.HOME ?? homedir(), '.codex')
    const base = (await readConfig(join(home, 'config.toml'))) ?? {}
    let overlay: Record<string, unknown> = {}
    for (let index = 0; index < args.length; index += 1) {
      const token = args[index]
      if (token === '--') {
        break
      }
      if (token === '--oss' || token.startsWith('--local-provider')) {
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
    return overridesSubscriptionProvider(effective)
  } catch {
    return true
  }
}
