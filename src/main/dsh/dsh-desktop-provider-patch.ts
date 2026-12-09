import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Document, isMap, isScalar, isSeq, parse, parseDocument, type YAMLMap } from 'yaml'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { acpRunFolder } from '../acp/launch/acp-private-temp'
import type { AcpPrepareConfigArgs } from '../acp/launch/acp-config-args'

const providerPatchRow = lazyZodSchema(() =>
  z.object({
    id: z.literal('llm-pi-ai'),
    config: z.object({ providers: z.record(z.string(), z.record(z.string(), z.json())) })
  })
)

export function dshDesktopProfilePatch(dshHome: string): string {
  return join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml')
}

async function readProviders(path: string) {
  const source = await readFile(path, 'utf8').catch((error: unknown) => {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return '[]'
    }
    throw error
  })
  const rows: unknown = parse(source, { logLevel: 'silent' })
  if (!Array.isArray(rows)) {
    return {}
  }
  return Object.fromEntries(
    rows.flatMap((row: unknown) => {
      const result = providerPatchRow.safeParse(row)
      return result.success ? Object.entries(result.data.config.providers) : []
    })
  )
}

function composeDshDesktopProviderPatch(
  composed: string,
  desktop: Record<string, Record<string, unknown>>
): string | undefined {
  const document = parseDocument(composed, { logLevel: 'silent' })
  if (document.errors.length > 0 || !isSeq(document.contents)) {
    return
  }
  const entries: readonly unknown[] = document.contents.items
  const row = entries.find((entry) => isMap(entry) && entry.get('id') === 'llm-pi-ai')
  if (!isMap(row)) {
    return
  }
  const disabled = row.get('disabled', true)
  if (disabled !== undefined && (!isScalar(disabled) || disabled.tag || disabled.value !== false)) {
    return
  }
  const existingConfig = row.get('config', true)
  const patch = new Document([{ id: 'llm-pi-ai', config: {} }])
  if (existingConfig !== undefined && !isMap(existingConfig)) {
    return
  }
  // Cordis replaces the entire config, including bundle-provided routes and YAML expressions.
  const config: YAMLMap = existingConfig ?? patch.createNode({})
  const existingProviders = config.get('providers', true)
  if (existingProviders !== undefined && !isMap(existingProviders)) {
    return
  }
  const providers: YAMLMap = existingProviders ?? patch.createNode({})
  const missing = Object.entries(desktop).filter(([route]) => !providers.has(route))
  if (missing.length === 0) {
    return
  }
  for (const [route, options] of missing) {
    providers.set(route, patch.createNode(options))
  }
  config.set('providers', providers)
  patch.setIn([0, 'config'], config)
  return patch.toString()
}

async function readDesktopProviderPatch(
  dshHome: string,
  dumpConfig: () => Promise<string>
): Promise<string | undefined> {
  try {
    const providers = await readProviders(dshDesktopProfilePatch(dshHome))
    if (Object.keys(providers).length === 0) {
      return undefined
    }
    return composeDshDesktopProviderPatch(await dumpConfig(), providers)
  } catch {
    // Desktop-only config errors should not stop an otherwise working ACP profile.
  }
  return undefined
}

export async function dshDesktopProviderPatchArgs(
  env: Readonly<Record<string, string>>,
  dumpConfig: () => Promise<string>,
  folder: () => Promise<string>
): Promise<string[]> {
  const dshHome = env.DSH_HOME?.trim()
  const patch = dshHome && (await readDesktopProviderPatch(dshHome, dumpConfig))
  if (!patch) {
    return []
  }
  const path = join(await folder(), 'desktop-provider.patch.yml')
  await writeFile(path, patch, { mode: 0o600 })
  return ['--patch', path]
}

export const prepareDshDesktopProviderArgs: AcpPrepareConfigArgs = async ({
  env,
  dataDirectory,
  dumpConfig
}) => {
  let folder: Awaited<ReturnType<typeof acpRunFolder>> | undefined
  try {
    const args = await dshDesktopProviderPatchArgs(env, dumpConfig, async () => {
      folder = await acpRunFolder(join(dataDirectory, 'dsh'))
      return folder.path
    })
    return folder ? { args, release: folder.remove } : undefined
  } catch (error) {
    await folder?.remove()
    throw error
  }
}
