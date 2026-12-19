import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { isRecord } from '../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import type { QuiboProviderStatus } from '../../shared/quibo-provider-status'
import { readEnvironmentVariable } from '../../shared/shell/launch/environment-overlay'

function field(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined
}

function modelName(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 80) : null
}

// Why: these files can hold secrets, so only the model name ever leaves this module.
async function readModel(
  path: string,
  parse: (text: string) => unknown,
  pick: (config: unknown) => unknown
): Promise<string | null> {
  try {
    return modelName(pick(parse(await readFile(path, 'utf8'))))
  } catch {
    return null
  }
}

export async function readConfiguredModels(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir()
): Promise<QuiboProviderStatus['models']> {
  const dir = (variable: string, fallback: string): string =>
    readEnvironmentVariable(env, variable)?.trim() || join(home, fallback)
  const [claude, codex, cursor, grok] = await Promise.all([
    readModel(join(dir('CLAUDE_CONFIG_DIR', '.claude'), 'settings.json'), JSON.parse, (config) =>
      field(config, 'model')
    ),
    readModel(join(dir('CODEX_HOME', '.codex'), 'config.toml'), parseToml, (config) =>
      field(config, 'model')
    ),
    readModel(join(home, '.cursor', 'cli-config.json'), JSON.parse, (config) => {
      const model = field(config, 'model')
      return field(model, 'displayName') ?? field(model, 'modelId')
    }),
    readModel(join(dir('GROK_HOME', '.grok'), 'config.toml'), parseToml, (config) =>
      field(field(config, 'models'), 'default')
    )
  ])
  return { claude, codex, cursor, grok }
}
