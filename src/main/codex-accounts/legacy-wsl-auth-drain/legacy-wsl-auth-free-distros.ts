/**
 * What the looks into distros (by registration GUID) found, kept across launches: `free` of a
 * retired Codex sign-in, or something `left`. In neither: no answer yet. Only for counting: a
 * clean-up must look again before it skips a distro.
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
import type { LegacyWslAuthFinding } from './legacy-wsl-auth-look'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

const DistroIdsSchema = lazyZodSchema(() => z.array(z.string().max(64)).max(1024))
const LooksSchema = lazyZodSchema(() =>
  z.object({ version: z.literal(1), free: DistroIdsSchema, left: DistroIdsSchema })
)

type Looks = { free: Set<string>; left: Set<string> }

let writing: Promise<void> = Promise.resolve()
/** Proofs that no longer hold but are still on disk; null: every one, as the distro is unknown. */
const unsavedDrops = new Map<string | null, 'left' | 'unknown'>()
/** A pending drain comes back often; without a new proof there is nothing more to drop. */
const savedDrops = new Set<string>()
const dropCounts = new Map<string, number>()

const filePath = (): string => join(getOrcaUserDataPath(), 'wsl-codex-auth-free-distros.json')

const bodyOf = ({ free, left }: Looks): string =>
  JSON.stringify({ version: 1, free: [...free], left: [...left] })

/** Null when a file is there but can't be read now: it may still hold a proof. */
async function readLooks(): Promise<Looks | null> {
  const none = { free: new Set<string>(), left: new Set<string>() }
  let raw: string
  try {
    raw = await readFile(filePath(), 'utf8')
  } catch (error) {
    return isDefinitiveAbsence(error) ? none : null
  }
  try {
    const parsed = LooksSchema.safeParse(JSON.parse(raw))
    return parsed.success
      ? { free: new Set(parsed.data.free), left: new Set(parsed.data.left) }
      : none
  } catch {
    return none
  }
}

/** Saves the finding and every drop not on disk yet; what can't be saved stays in `unsavedDrops`. */
function save(look?: { distroId: string | null; finding: LegacyWslAuthFinding }): Promise<void> {
  writing = writing.then(async () => {
    if (look?.finding === 'free') {
      unsavedDrops.delete(look.distroId)
    } else if (look && unsavedDrops.get(look.distroId) !== 'left') {
      unsavedDrops.set(look.distroId, look.finding)
    }
    let saved = await readLooks()
    if (!saved) {
      if (unsavedDrops.size === 0 || !(await removeFile())) {
        return
      }
      saved = { free: new Set(), left: new Set() }
    }
    const next: Looks = { free: new Set(saved.free), left: new Set(saved.left) }
    for (const [distroId, finding] of unsavedDrops) {
      if (distroId === null) {
        next.free.clear()
      } else {
        next.free.delete(distroId)
        if (finding === 'left') {
          next.left.add(distroId)
        }
      }
    }
    if (look?.finding === 'free' && look.distroId) {
      next.free.add(look.distroId)
      next.left.delete(look.distroId)
    }
    if (bodyOf(next) !== bodyOf(saved)) {
      const path = filePath()
      try {
        await writeFileDurable(durableWriteTempPath(path), path, bodyOf(next), 0o600)
      } catch (error) {
        console.warn('[codex-wsl-auth-drain] Could not save which distros are done:', error)
        if (unsavedDrops.size > 0 && !(await removeFile())) {
          return
        }
      }
    }
    unsavedDrops.clear()
  })
  return writing
}

async function removeFile(): Promise<boolean> {
  return rm(filePath(), { force: true }).then(
    () => true,
    () => false
  )
}

const nameKey = (distro: string): string => distro.trim().toLowerCase()

export async function saveLegacyWslAuthLook(
  distro: string,
  distroId: string,
  look: () => Promise<LegacyWslAuthFinding>
): Promise<void> {
  const key = nameKey(distro)
  const dropsBefore = dropCounts.get(key)
  const finding = await look()
  // A drain met a sign-in meanwhile, which the look may have missed.
  if (finding === 'free' && dropCounts.get(key) !== dropsBefore) {
    return
  }
  savedDrops.clear()
  await save({ distroId, finding })
}

/** The drain met a sign-in, or couldn't tell. An unknown id takes every proof with it. */
export async function dropLegacyWslAuthProof(
  distro: string,
  finding: 'left' | 'unknown'
): Promise<void> {
  dropCounts.set(nameKey(distro), (dropCounts.get(nameKey(distro)) ?? 0) + 1)
  const key = `${finding} ${nameKey(distro)}`
  if (savedDrops.has(key)) {
    return
  }
  savedDrops.add(key)
  await save({ distroId: await readWslDistroRegistryId(distro).catch(() => null), finding })
  if (unsavedDrops.size > 0) {
    savedDrops.delete(key)
  }
}

export type UnprovenLegacyAuthDistros = {
  /** Installed user distros without a proof. */
  unproven: number
  /** Of those, the ones where Orca looked and something is left; null while that can't be read. */
  left: number | null
}

/** Null when the registrations could not be read. */
export async function countDistrosWithUnprovenLegacyAuth(
  registrations: readonly WslDistroRegistration[] | null
): Promise<UnprovenLegacyAuthDistros | null> {
  if (!registrations) {
    return null
  }
  await (unsavedDrops.size > 0 ? save() : writing)
  const looks = await readLooks()
  const unproven = registrations.filter(
    ({ id, distro }) =>
      filterUserWslDistros([distro]).length > 0 &&
      (!looks?.free.has(id) || unsavedDrops.has(id) || unsavedDrops.has(null))
  )
  return {
    unproven: unproven.length,
    left:
      looks &&
      unproven.filter(({ id }) => looks.left.has(id) || unsavedDrops.get(id) === 'left').length
  }
}
