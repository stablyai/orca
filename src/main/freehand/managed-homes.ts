// Track Freehand config paths Orca has installed hooks into so profile switches never orphan them.
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { getFreehandTargetConfigPaths, type FreehandHookTargetOptions } from './hook-settings'

function getManagedHomesRegistryPath(): string {
  return join(homedir(), '.orca', 'agent-hooks', 'freehand-managed-configs.json')
}

async function pathExistsAsync(pathValue: string): Promise<boolean> {
  return await access(pathValue)
    .then(() => true)
    .catch(() => false)
}

export async function readManagedFreehandConfigPaths(): Promise<string[]> {
  const registryPath = getManagedHomesRegistryPath()
  try {
    const parsed: unknown = JSON.parse(await readFile(registryPath, 'utf8'))
    if (!Array.isArray(parsed)) {
      return []
    }
    return [
      ...new Set(
        parsed
          .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
          .map((entry) => resolve(entry))
      )
    ]
  } catch {
    return []
  }
}

async function writeManagedFreehandConfigPaths(paths: readonly string[]): Promise<void> {
  const registryPath = getManagedHomesRegistryPath()
  try {
    if (paths.length === 0) {
      if (await pathExistsAsync(registryPath)) {
        await rm(registryPath, { force: true })
      }
      return
    }
    await mkdir(dirname(registryPath), { recursive: true })
    await writeFile(registryPath, `${JSON.stringify(paths, null, 2)}\n`, 'utf8')
  } catch {
    // Best-effort tracking: registry I/O errors must never fail hook installation or removal.
  }
}

export async function recordManagedFreehandConfigPath(configPath: string): Promise<void> {
  const normalized = resolve(configPath)
  const existing = await readManagedFreehandConfigPaths()
  if (existing.includes(normalized)) {
    return
  }
  await writeManagedFreehandConfigPaths([...existing, normalized])
}

export async function forgetManagedFreehandConfigPath(configPath: string): Promise<void> {
  const normalized = resolve(configPath)
  const existing = await readManagedFreehandConfigPaths()
  const next = existing.filter((entry) => entry !== normalized)
  if (next.length !== existing.length) {
    await writeManagedFreehandConfigPaths(next)
  }
}

export async function collectFreehandRemovalTargets(
  options?: FreehandHookTargetOptions
): Promise<{ primary: string; all: string[] }> {
  const { primary, all } = getFreehandTargetConfigPaths(options)
  if (options?.freehandHome?.trim()) {
    return { primary, all }
  }
  const seen = new Set(all.map((configPath) => resolve(configPath)))
  const targets = [...all]
  for (const recorded of await readManagedFreehandConfigPaths()) {
    if (seen.has(recorded)) {
      continue
    }
    if (!(await pathExistsAsync(recorded))) {
      await forgetManagedFreehandConfigPath(recorded)
      continue
    }
    seen.add(recorded)
    targets.push(recorded)
  }
  return { primary, all: targets }
}
