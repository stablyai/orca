/**
 * Distros (by registration GUID) proven to hold no retired Codex sign-in, kept across launches.
 * A distro missing here is unproven, so an unreadable file proves nothing.
 */
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { getOrcaUserDataPath } from '../../codex/configuration/homes/codex-home-paths'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { filterUserWslDistros } from '../../wsl/discovery/wsl-distro-list-output'
import {
  readWslDistroRegistryId,
  type WslDistroRegistration
} from '../../wsl/discovery/wsl-distro-registry-id'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

const FreeDistrosSchema = lazyZodSchema(() =>
  z.object({ version: z.literal(1), distroIds: z.array(z.string().max(64)).max(1024) })
)

let writing: Promise<void> = Promise.resolve()
/** A pending drain comes back often; without a new proof there is nothing more to drop. */
const droppedDistros = new Set<string>()

const filePath = (): string => join(getOrcaUserDataPath(), 'wsl-codex-auth-free-distros.json')

async function readFreeDistroIds(): Promise<Set<string>> {
  try {
    const parsed = FreeDistrosSchema.safeParse(JSON.parse(await readFile(filePath(), 'utf8')))
    return new Set(parsed.success ? parsed.data.distroIds : [])
  } catch {
    return new Set()
  }
}

function update(change: (ids: Set<string>) => void): Promise<void> {
  writing = writing.then(async () => {
    const saved = await readFreeDistroIds()
    const next = new Set(saved)
    change(next)
    if (next.size === saved.size) {
      return
    }
    const path = filePath()
    const body = JSON.stringify({ version: 1, distroIds: [...next] })
    try {
      await writeFileDurable(durableWriteTempPath(path), path, body, 0o600)
    } catch (error) {
      console.warn('[codex-wsl-auth-drain] Could not save which distros are done:', error)
      // A proof that no longer holds must not outlive a failed save.
      if (next.size < saved.size) {
        await rm(path, { force: true }).catch(() => {})
      }
    }
  })
  return writing
}

export function saveLegacyWslAuthLook(distroId: string, free: boolean): Promise<void> {
  droppedDistros.clear()
  return update((ids) => void (free ? ids.add(distroId) : ids.delete(distroId)))
}

/** The drain met a sign-in, or couldn't tell. An unknown id takes every proof with it. */
export async function dropLegacyWslAuthProof(distro: string): Promise<void> {
  const key = distro.trim().toLowerCase()
  if (droppedDistros.has(key)) {
    return
  }
  droppedDistros.add(key)
  const distroId = await readWslDistroRegistryId(distro).catch(() => null)
  await update((ids) => void (distroId ? ids.delete(distroId) : ids.clear()))
}

/** Installed user distros without a proof; null when the registrations could not be read. */
export async function countDistrosWithUnprovenLegacyAuth(
  registrations: readonly WslDistroRegistration[] | null
): Promise<number | null> {
  if (!registrations) {
    return null
  }
  const free = await readFreeDistroIds()
  return registrations.filter(
    ({ id, distro }) => filterUserWslDistros([distro]).length > 0 && !free.has(id)
  ).length
}
