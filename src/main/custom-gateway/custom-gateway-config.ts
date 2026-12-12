import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  claudeGatewayBaseUrl,
  customGatewayProblem,
  GATEWAY_KEY_ENV,
  type CustomGateway,
  type CustomGatewayUpdate
} from '../../shared/custom-gateway/custom-gateway'

type Provider = {
  npm?: string
  name?: string
  options?: { baseURL?: string; apiKey?: string }
  models?: Record<string, { name?: string }>
}
type OpenCodeConfig = { model?: string; provider?: Record<string, Provider> }
type Found = { path: string; config: OpenCodeConfig; providerId: string; provider: Provider }

function configDir(): string {
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'opencode')
}

/** The provider OpenCode's default model names, else the first one with a base URL. */
function findGatewayProvider(dir: string): Found | null {
  let fallback: Found | null = null
  for (const file of ['config.json', 'opencode.json']) {
    const path = join(dir, file)
    if (!existsSync(path)) {
      continue
    }
    let config: OpenCodeConfig
    try {
      config = JSON.parse(readFileSync(path, 'utf8')) as OpenCodeConfig
    } catch {
      continue
    }
    const providers = config.provider ?? {}
    const preferred = config.model?.split('/')[0]
    if (preferred && providers[preferred]?.options?.baseURL) {
      return { path, config, providerId: preferred, provider: providers[preferred] }
    }
    const first = Object.entries(providers).find(([, value]) => value.options?.baseURL)
    if (first) {
      fallback ??= { path, config, providerId: first[0], provider: first[1] }
    }
  }
  return fallback
}

function resolveApiKey(value: string | undefined): string {
  const reference = value?.match(/^\{env:([A-Za-z0-9_]+)\}$/)
  return reference ? (process.env[reference[1]] ?? '') : (value ?? '')
}

export function readCustomGateway(dir = configDir()): CustomGateway | null {
  const found = findGatewayProvider(dir)
  if (!found) {
    return null
  }
  const { provider, providerId, config, path } = found
  const models = Object.entries(provider.models ?? {}).map(([id, model]) => ({
    id,
    name: model.name ?? id
  }))
  const [preferred, ...model] = (config.model ?? '').split('/')
  return {
    configPath: path,
    providerId,
    name: provider.name ?? providerId,
    baseURL: provider.options?.baseURL ?? '',
    models,
    defaultModel: preferred === providerId ? model.join('/') : (models[0]?.id ?? ''),
    hasApiKey: resolveApiKey(provider.options?.apiKey) !== ''
  }
}

export function writeCustomGateway(update: CustomGatewayUpdate, dir = configDir()): CustomGateway {
  const problem = customGatewayProblem(update)
  if (problem) {
    throw new Error(problem)
  }
  const found = findGatewayProvider(dir)
  if (!found || found.providerId !== update.providerId) {
    throw new Error('The provider is no longer in the OpenCode config.')
  }
  const { provider, config, path } = found
  provider.options = {
    ...provider.options,
    baseURL: update.baseURL,
    ...(update.apiKey ? { apiKey: update.apiKey } : {})
  }
  config.model = `${update.providerId}/${update.defaultModel}`
  const temporary = `${path}.orca-tmp`
  writeFileSync(temporary, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 })
  renameSync(temporary, path)
  return readCustomGateway(dir) as CustomGateway
}

/** Adds the key only for an agent already pointed at this gateway, so it goes to no other host. */
export function applyCustomGatewayKey(
  env: Record<string, string>,
  launch: { agent?: string; command?: string },
  dir = configDir()
): void {
  const wantsCodex = launch.agent === 'codex' || launch.command?.includes(GATEWAY_KEY_ENV) === true
  if (!wantsCodex && !env.ANTHROPIC_BASE_URL) {
    return
  }
  const found = findGatewayProvider(dir)
  const key = resolveApiKey(found?.provider.options?.apiKey)
  const baseURL = found?.provider.options?.baseURL
  if (!key || !baseURL) {
    return
  }
  if (wantsCodex) {
    env[GATEWAY_KEY_ENV] = key
  }
  if (env.ANTHROPIC_BASE_URL === claudeGatewayBaseUrl(baseURL)) {
    env.ANTHROPIC_AUTH_TOKEN = key
    delete env.ANTHROPIC_API_KEY
  }
}
