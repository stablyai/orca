import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const DSH_ACP_BOOT_BARRIER_PLUGIN_FILE = 'orca-acp-boot-barrier.mjs'
const DSH_ACP_BOOT_BARRIER_PATCH_FILE = 'orca-acp-boot-barrier.patch.json'

// Wait for sibling Cordis entries (notably async credentials and LLM provider rows) to settle
// before `acp-app-startup` unblocks `acp` stdio, avoiding an early `session/new` missing models.
const DSH_ACP_BOOT_BARRIER_PLUGIN_SOURCE = `export const name = 'orca-acp-boot-barrier'
export async function apply(ctx) {
  try {
    const loader = ctx.get('loader')
    if (loader && typeof loader.entries === 'function') {
      const selfEntry = ctx.fiber?.entry
      const deadline = Date.now() + 5000
      for (let round = 0; round < 32; round++) {
        const tasks = [...loader.entries()]
          .filter(
            (entry) =>
              entry !== selfEntry &&
              entry.options?.id !== 'acp' &&
              entry.options?.id !== 'acp-app-startup' &&
              !entry.subgroup &&
              !entry.subtree
          )
          .map((entry) => entry._initTask || entry.fiber?.inertia)
          .filter(Boolean)
        if (tasks.length === 0) break
        const remaining = deadline - Date.now()
        if (remaining <= 0) break
        let timer
        const settled = await Promise.race([
          Promise.allSettled(tasks).then(() => true),
          new Promise((resolve) => {
            timer = setTimeout(() => resolve(false), remaining)
            timer.unref?.()
          })
        ])
        if (timer) clearTimeout(timer)
        if (!settled) break
      }
    }
  } catch {
    // Degrade to no barrier if DSH Cordis internals change in a future release.
  } finally {
    ctx.provide('orcaAcpBootReady', true)
  }
}
`

export const DSH_ACP_BOOT_BARRIER_PATCH_ENTRIES = [
  { insert: [{ id: 'orca-acp-boot-barrier', name: `./${DSH_ACP_BOOT_BARRIER_PLUGIN_FILE}` }] },
  { id: 'acp-app-startup', inject: ['orcaAcpBootReady'] }
] as const

const DSH_ACP_BOOT_BARRIER_PATCH_JSON = JSON.stringify(DSH_ACP_BOOT_BARRIER_PATCH_ENTRIES)

const inFlightEnsure = new Map<string, Promise<string>>()

export async function writeDshAcpBootBarrierPlugin(folder: string): Promise<void> {
  await writeFile(
    join(folder, DSH_ACP_BOOT_BARRIER_PLUGIN_FILE),
    DSH_ACP_BOOT_BARRIER_PLUGIN_SOURCE,
    { mode: 0o600 }
  )
}

async function writeFileIfChanged(path: string, content: string): Promise<void> {
  if ((await readFile(path, 'utf8').catch(() => null)) === content) {
    return
  }
  const staged = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(staged, content, { mode: 0o600 })
    await rename(staged, path)
  } catch (error) {
    await unlink(staged).catch(() => undefined)
    // Concurrent process on Windows may have moved identical bytes into place.
    if ((await readFile(path, 'utf8').catch(() => null)) === content) {
      return
    }
    throw error
  }
}

export function ensureDshAcpBootBarrierPatch(dataDirectory: string): Promise<string> {
  const dir = join(dataDirectory, 'dsh-acp-boot-barrier')
  const existing = inFlightEnsure.get(dir)
  if (existing) {
    return existing
  }
  const run = (async (): Promise<string> => {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const pluginPath = join(dir, DSH_ACP_BOOT_BARRIER_PLUGIN_FILE)
    const patchPath = join(dir, DSH_ACP_BOOT_BARRIER_PATCH_FILE)
    await writeFileIfChanged(pluginPath, DSH_ACP_BOOT_BARRIER_PLUGIN_SOURCE)
    await writeFileIfChanged(patchPath, DSH_ACP_BOOT_BARRIER_PATCH_JSON)
    return patchPath
  })().finally(() => {
    if (inFlightEnsure.get(dir) === run) {
      inFlightEnsure.delete(dir)
    }
  })
  inFlightEnsure.set(dir, run)
  return run
}
