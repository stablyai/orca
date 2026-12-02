import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { isRecord } from '../../../../shared/agent-status/child-work/agent-status-child-work-value-guards'

/**
 * The effective context window of the models a Codex account can run, read from that
 * account home's own provider catalog.
 *
 * Codex measures a turn against the model's context window scaled by the model's
 * effective percent (`context_window * effective_context_window_percent`). A model's
 * `max_context_window` is the family's ceiling and `auto_compact_token_limit` is when
 * the agent compacts; neither is the window a turn is measured against. A model the
 * catalog does not describe stays unconfirmed instead of borrowing another number.
 */
export type CodexProviderModelWindows = {
  /** The catalog the windows came from; absent when the account home names none. */
  source?: string
  /** The provider the catalog belongs to, as the account home configures it. */
  provider?: string
  /** Each described model's effective window, keyed by the id the listing uses. */
  windows: Map<string, number>
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

/** The window a turn of this model is measured against. */
export function codexEffectiveContextWindow(row: Record<string, unknown>): number | undefined {
  const contextWindow = positiveNumber(row.context_window)
  if (contextWindow === undefined) {
    return undefined
  }
  const percent = positiveNumber(row.effective_context_window_percent) ?? 100
  return Math.floor((contextWindow * percent) / 100)
}

function catalogModelId(row: Record<string, unknown>): string | undefined {
  for (const key of ['slug', 'id', 'model']) {
    const value = row[key]
    if (typeof value === 'string' && value.trim()) {
      return value.trim()
    }
  }
  return undefined
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return null
  }
}

/** The account home's own provider catalog: the configured one, else Codex's model cache. */
export async function codexProviderCatalogPath(accountHome: string): Promise<{
  path: string
  provider?: string
}> {
  let provider: string | undefined
  let catalog: string | undefined
  try {
    const parsed = parseToml(await readFile(join(accountHome, 'config.toml'), 'utf8'))
    const config = isRecord(parsed) ? parsed : {}
    if (typeof config.model_provider === 'string' && config.model_provider.trim()) {
      provider = config.model_provider.trim()
    }
    if (typeof config.model_catalog_json === 'string' && config.model_catalog_json.trim()) {
      catalog = config.model_catalog_json.trim()
    }
  } catch {
    // An unreadable config leaves the provider unknown; the cache below still applies.
  }
  if (catalog) {
    return { path: isAbsolute(catalog) ? catalog : join(accountHome, catalog), provider }
  }
  return { path: join(accountHome, 'models_cache.json'), provider }
}

/**
 * Every model's effective window in the account home's provider catalog. The catalog
 * belongs to the configured provider, so a model another provider describes stays
 * unconfirmed rather than borrowing a number.
 */
export async function readCodexProviderModelWindows(
  accountHome: string
): Promise<CodexProviderModelWindows> {
  const { path, provider } = await codexProviderCatalogPath(accountHome)
  const catalog = await readJson(path)
  const rows = isRecord(catalog) && Array.isArray(catalog.models) ? catalog.models : []
  const windows = new Map<string, number>()
  for (const row of rows) {
    if (!isRecord(row)) {
      continue
    }
    const id = catalogModelId(row)
    const window = codexEffectiveContextWindow(row)
    if (id && window !== undefined) {
      windows.set(id, window)
    }
  }
  return { source: path, ...(provider ? { provider } : {}), windows }
}
