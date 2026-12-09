import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'

type DshPatchRow = { id?: string; config?: { provider?: string; model?: string } } | null

async function readPatchRows(path: string): Promise<DshPatchRow[]> {
  try {
    const rows: unknown = parseYaml(await readFile(path, 'utf8'))
    return Array.isArray(rows) ? rows : []
  } catch {
    return []
  }
}

function routeOf(rows: DshPatchRow[], id: string): string | undefined {
  const config = rows.findLast((row) => row?.id === id)?.config
  return config?.provider && config.model
    ? JSON.stringify([config.provider, config.model])
    : undefined
}

/** DSH Desktop's signed-in `agent-default-model`, which `dsh --profile acp` ignores (0.2.2). */
export async function readDshConfiguredModel(
  env: Readonly<Record<string, string | undefined>>
): Promise<string | undefined> {
  const home = env.DSH_HOME || join(homedir(), '.dsh')
  const [global, acp, desktop] = await Promise.all([
    readPatchRows(join(home, 'cordis.patch.yml')),
    readPatchRows(join(home, 'profiles', 'acp', 'cordis.patch.yml')),
    readPatchRows(join(home, 'profiles', 'desktop', 'cordis.patch.yml'))
  ])
  // DSH applies the profile patch before the home patch.
  const acpRows = [...acp, ...global]
  // DSH already starts on an explicit `acp` route.
  if (routeOf(acpRows, 'acp')) {
    return undefined
  }
  return routeOf(acpRows, 'agent-default-model') ?? routeOf(desktop, 'agent-default-model')
}
