import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ScalarTag } from 'yaml'
import { isPlainRecord } from '../../shared/validation/plain-record'
import {
  flattenPatchRows,
  readPatchRows,
  resolveDshHomeForEnv,
  resolvePatchRow
} from './dsh-configured-model'

const PI_AI_ADAPTER = 'llm-pi-ai'
/** Adds one route beside the adapter's `providers`, which a patch could only replace as a whole. */
const PROVIDER_ROW_PLUGIN = '@deepseek-ai/dsh-llm-pi-ai/provider'

// The JSON form of a `!!js` value, which DSH evaluates itself.
const EXPRESSION_TAG: ScalarTag = {
  tag: 'tag:yaml.org,2002:js',
  resolve: (source) => ({ __jsExpr: source })
}

const isDictionary = (value: unknown): value is Record<string, unknown> =>
  isPlainRecord(value) && !Object.hasOwn(value, '__jsExpr')

function piAiProviders(config: unknown): Record<string, unknown> | undefined {
  const row = config ?? {}
  const providers = isDictionary(row) ? (row.providers ?? {}) : undefined
  return isDictionary(providers) ? providers : undefined
}

async function missingDesktopRoutes(
  env: Readonly<Record<string, string>>
): Promise<[string, Record<string, unknown>][]> {
  const dshHome = resolveDshHomeForEnv(env)
  const [desktop, acp, home] = await Promise.all(
    [join(dshHome, 'profiles', 'desktop'), join(dshHome, 'profiles', 'acp'), dshHome].map(
      (directory) => readPatchRows(join(directory, 'cordis.patch.yml'), [EXPRESSION_TAG])
    )
  )
  if (!desktop.ok || !acp.ok || !home.ok) {
    return []
  }
  // DSH applies the home patch over every profile.
  const desktopRow = resolvePatchRow([...desktop.rows, ...home.rows], PI_AI_ADAPTER)
  const acpRows = [...acp.rows, ...home.rows]
  const acpProviders = piAiProviders(resolvePatchRow(acpRows, PI_AI_ADAPTER).config)
  if (desktopRow.disabled !== 'enabled' || !acpProviders) {
    return []
  }
  // An added row would replace ACP's own route of the same name.
  const acpRoutes = new Set<unknown>(Object.keys(acpProviders))
  for (const row of flattenPatchRows(acpRows)) {
    if (row.name === PROVIDER_ROW_PLUGIN && isDictionary(row.config)) {
      acpRoutes.add(row.config.provider)
    }
  }
  return Object.entries(piAiProviders(desktopRow.config) ?? {}).filter(
    (entry): entry is [string, Record<string, unknown>] =>
      isDictionary(entry[1]) && !acpRoutes.has(entry[0])
  )
}

/** Arguments that give an ACP launch the DSH Desktop provider routes its profile lacks. */
export async function dshDesktopProviderArgs(
  folder: string,
  env: Readonly<Record<string, string>>
): Promise<string[]> {
  try {
    const routes = await missingDesktopRoutes(env)
    if (routes.length === 0) {
      return []
    }
    const insert = routes.map(([provider, profile], index) => ({
      id: `orca-desktop-provider-${index}`,
      name: PROVIDER_ROW_PLUGIN,
      config: { ...profile, provider }
    }))
    const path = join(folder, 'desktop-providers.patch.json')
    await writeFile(path, JSON.stringify([{ insert }]), { mode: 0o600 })
    return ['--patch', path]
  } catch (error) {
    // Desktop's configuration must never stop an ACP profile that works without it.
    console.warn('[dsh] DSH Desktop providers were not added to the ACP launch:', error)
    return []
  }
}
