import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parse as parseJsonc } from 'jsonc-parser'
import { parse as parseYaml } from 'yaml'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { openCodeModelConfigFiles } from '../../opencode/model-launch/opencode-model-config-files'
import { acpCatalogModelWindow, type AcpModelWindowCatalog } from './acp-model-window'
import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'

const OMP_MODELS = lazyZodSchema(() =>
  z.looseObject({
    providers: z
      .record(
        z.string(),
        z.looseObject({
          models: z
            .array(
              z.looseObject({
                id: z.string().min(1),
                contextWindow: z.number().int().positive().optional()
              })
            )
            .optional()
        })
      )
      .optional()
  })
)

const OPENCODE_CONFIG = lazyZodSchema(() =>
  z.looseObject({
    provider: z
      .record(
        z.string(),
        z.looseObject({
          models: z
            .record(
              z.string(),
              z.looseObject({
                limit: z.looseObject({ context: z.number().int().positive().optional() }).optional()
              })
            )
            .optional()
        })
      )
      .optional()
  })
)

const HERMES_CONTEXT_LENGTHS = lazyZodSchema(() =>
  z.looseObject({ context_lengths: z.record(z.string(), z.number().int().positive()) })
)

async function readText(path: string): Promise<string | null> {
  return readFile(path, 'utf8').catch(() => null)
}

/** OMP's own catalog: the window each model runs under, including its routing groups' budgets. */
async function readOmpModelWindows(
  env: Readonly<Record<string, string>>
): Promise<AcpModelWindowCatalog> {
  const directory = env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), '.omp', 'agent')
  const text = await readText(join(directory, 'models.yml'))
  if (!text) {
    return new Map()
  }
  const parsed = OMP_MODELS.safeParse(parseYaml(text))
  if (!parsed.success) {
    return new Map()
  }
  const windows = new Map<string, number>()
  for (const [provider, entry] of Object.entries(parsed.data.providers ?? {})) {
    for (const model of entry.models ?? []) {
      if (model.contextWindow) {
        windows.set(`${provider}/${model.id}`, model.contextWindow)
      }
    }
  }
  return windows
}

/** OpenCode's config files: each provider model's own context limit. */
async function readOpenCodeModelWindows(
  env: Readonly<Record<string, string>>,
  directory: string
): Promise<AcpModelWindowCatalog> {
  const windows = new Map<string, number>()
  const files = openCodeModelConfigFiles({ env, homePath: homedir(), directory })
  for (const file of files) {
    const text = await readText(file)
    if (!text) {
      continue
    }
    let document: unknown
    try {
      document = parseJsonc(text)
    } catch {
      continue
    }
    const parsed = OPENCODE_CONFIG.safeParse(document)
    if (!parsed.success) {
      continue
    }
    for (const [provider, entry] of Object.entries(parsed.data.provider ?? {})) {
      for (const [model, definition] of Object.entries(entry.models ?? {})) {
        const context = definition.limit?.context
        if (context) {
          windows.set(`${provider}/${model}`, context)
        }
      }
    }
  }
  return windows
}

/**
 * Hermes' own cache of the context lengths it resolved, keyed `model@endpoint`. The same model
 * under two endpoints with different windows stays unknown: the endpoint is not in the ACP id.
 */
async function readHermesModelWindows(
  env: Readonly<Record<string, string>>
): Promise<AcpModelWindowCatalog> {
  const home = env.HERMES_HOME?.trim()
  if (!home) {
    return new Map()
  }
  const text = await readText(join(home, 'context_length_cache.yaml'))
  if (!text) {
    return new Map()
  }
  const parsed = HERMES_CONTEXT_LENGTHS.safeParse(parseYaml(text))
  if (!parsed.success) {
    return new Map()
  }
  const lengths = new Map<string, Set<number>>()
  for (const [key, tokens] of Object.entries(parsed.data.context_lengths)) {
    const model = key.split('@')[0]?.trim()
    if (!model) {
      continue
    }
    const known = lengths.get(model) ?? new Set<number>()
    known.add(tokens)
    lengths.set(model, known)
  }
  const windows = new Map<string, number>()
  for (const [model, known] of lengths) {
    if (known.size === 1) {
      windows.set(model, [...known][0])
    }
  }
  return windows
}

// A catalog that cannot be read in time leaves the models without windows; the chat still opens.
const CATALOG_READ_TIMEOUT_MS = 3_000

async function readAgentModelWindowCatalog(input: {
  agent: string
  env: Readonly<Record<string, string>>
  directory: string
}): Promise<AcpModelWindowCatalog> {
  const { agent, env, directory } = input
  if (agent === 'omp') {
    return readOmpModelWindows(env)
  }
  if (agent === 'opencode' || agent === 'opencode2') {
    return readOpenCodeModelWindows(env, directory)
  }
  if (agent === 'hermes') {
    return readHermesModelWindows(env)
  }
  return new Map()
}

/** The agent's own catalog of model windows; an agent without one has no windows to show. */
export async function readAcpModelWindowCatalog(input: {
  agent: string
  env: Readonly<Record<string, string>>
  directory: string
}): Promise<AcpModelWindowCatalog> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<AcpModelWindowCatalog>((resolve) => {
    timer = setTimeout(() => resolve(new Map()), CATALOG_READ_TIMEOUT_MS)
    timer.unref?.()
  })
  try {
    // A malformed catalog must not abort the chat's model discovery; it leaves the models without windows.
    return await Promise.race([readAgentModelWindowCatalog(input).catch(() => new Map()), timeout])
  } finally {
    if (timer) {
      clearTimeout(timer)
    }
  }
}

/** Stamps each model's window from the account's own catalog; a model it names keeps none. */
export async function withAcpModelWindows(
  models: readonly AgentSessionModelOption[],
  agent: string,
  env: Readonly<Record<string, string>>,
  directory: string
): Promise<AgentSessionModelOption[]> {
  const windows = await readAcpModelWindowCatalog({ agent, env, directory })
  return models.map((model) => {
    const tokens = model.contextWindowTokens ?? acpCatalogModelWindow(windows, model.id)
    return tokens ? { ...model, contextWindowTokens: tokens } : model
  })
}
