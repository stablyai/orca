import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse } from 'yaml'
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

async function readDesktopProviderPatch(dshHome: string): Promise<string | undefined> {
  try {
    const providers = await readProviders(dshDesktopProfilePatch(dshHome))
    if (Object.keys(providers).length === 0) {
      return undefined
    }
    const acp = await readProviders(join(dshHome, 'profiles', 'acp', 'cordis.patch.yml'))
    const global = await readProviders(join(dshHome, 'cordis.patch.yml'))
    const missing = Object.entries(providers).filter(
      ([route]) => !Object.hasOwn(acp, route) && !Object.hasOwn(global, route)
    )
    if (missing.length > 0) {
      return JSON.stringify([
        { id: 'llm-pi-ai', config: { providers: Object.fromEntries(missing) } }
      ])
    }
  } catch {
    // Desktop-only config errors should not stop an otherwise working ACP profile.
  }
  return undefined
}

export async function dshDesktopProviderPatchArgs(
  env: Readonly<Record<string, string>>,
  folder: () => Promise<string>
): Promise<string[]> {
  const dshHome = env.DSH_HOME?.trim()
  const patch = dshHome && (await readDesktopProviderPatch(dshHome))
  if (!patch) {
    return []
  }
  const path = join(await folder(), 'desktop-provider.patch.json')
  await writeFile(path, patch, { mode: 0o600 })
  return ['--patch', path]
}

export const prepareDshDesktopProviderArgs: AcpPrepareConfigArgs = async ({
  env,
  dataDirectory
}) => {
  let folder: Awaited<ReturnType<typeof acpRunFolder>> | undefined
  try {
    const args = await dshDesktopProviderPatchArgs(env, async () => {
      folder = await acpRunFolder(join(dataDirectory, 'dsh'))
      return folder.path
    })
    return folder ? { args, release: folder.remove } : undefined
  } catch (error) {
    await folder?.remove()
    throw error
  }
}
