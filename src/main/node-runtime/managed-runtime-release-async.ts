import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import {
  RUNTIME_RELEASE_RECEIPT,
  runtimeReleaseId,
  type InstalledRuntimeReleases,
  type ManagedRuntimePin
} from './managed-runtime-release'

const RECEIPT_MAX_BYTES = 8 * 1024
const VERSION_ORDER = new Intl.Collator(undefined, { numeric: true })

const runtimeReleaseReceiptSchema = lazyZodSchema(() =>
  z.object({
    releaseId: z.string().regex(/^[a-f0-9]{64}(?:[a-f0-9]{64})?$/),
    version: z.string().min(1),
    platform: z.string(),
    arch: z.string(),
    members: z
      .array(z.object({ path: z.string().min(1), bytes: z.number().int().positive() }))
      .min(1)
  })
)

type ReleaseRead = { releaseId: string } | 'broken' | 'unreadable'

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

async function readReleaseAsync(folder: string, version: string): Promise<ReleaseRead> {
  try {
    const receiptPath = join(folder, RUNTIME_RELEASE_RECEIPT)
    const [folderStat, receiptStat] = await Promise.all([lstat(folder), lstat(receiptPath)])
    if (
      !folderStat.isDirectory() ||
      !receiptStat.isFile() ||
      receiptStat.size > RECEIPT_MAX_BYTES
    ) {
      return 'broken'
    }
    const receipt = runtimeReleaseReceiptSchema.safeParse(
      parseJson(await readFile(receiptPath, 'utf8'))
    )
    if (
      !receipt.success ||
      receipt.data.version !== version ||
      receipt.data.platform !== process.platform ||
      receipt.data.arch !== process.arch
    ) {
      return 'broken'
    }
    for (const member of receipt.data.members) {
      const segments = member.path.split('/')
      if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
        return 'broken'
      }
      const file = await lstat(join(folder, ...segments))
      if (
        !file.isFile() ||
        file.size !== member.bytes ||
        (process.platform !== 'win32' && (file.mode & 0o111) === 0)
      ) {
        return 'broken'
      }
    }
    return { releaseId: receipt.data.releaseId }
  } catch (error) {
    return isDefinitiveAbsence(error) ? 'broken' : 'unreadable'
  }
}

export async function resolveInstalledRuntimeReleaseAsync(
  root: string,
  pin: ManagedRuntimePin | null
): Promise<InstalledRuntimeReleases> {
  let names: string[]
  try {
    names = await readdir(root)
  } catch (error) {
    return { release: null, broken: [], unreadable: !isDefinitiveAbsence(error) }
  }
  const reads = await Promise.all(
    names
      .filter((name) => !name.startsWith('.'))
      .map(async (name) => ({ name, read: await readReleaseAsync(join(root, name), name) }))
  )
  const releases = reads.flatMap(({ name, read }) =>
    typeof read === 'object' ? [{ name, releaseId: read.releaseId }] : []
  )
  const pinned = releases.find(
    (release) => release.name === pin?.version && release.releaseId === runtimeReleaseId(pin)
  )
  const chosen = pinned ?? releases.sort((a, b) => VERSION_ORDER.compare(b.name, a.name))[0]
  return {
    release: chosen
      ? { folder: join(root, chosen.name), version: chosen.name, current: chosen === pinned }
      : null,
    broken: reads.filter(({ read }) => read === 'broken').map(({ name }) => name),
    unreadable: reads.some(({ read }) => read === 'unreadable')
  }
}

/** Require every pinned companion beside the resolved executable; never launch an isolated server file. */
export async function copyBesidePinnedMembersAsync(
  command: string,
  pin: ManagedRuntimePin | null
): Promise<string | null> {
  try {
    const real = await realpath(command)
    const members = pin && 'members' in pin ? pin.members : []
    for (const member of members) {
      const file = await stat(join(dirname(real), basename(member.path)))
      if (!file.isFile() || (process.platform !== 'win32' && (file.mode & 0o111) === 0)) {
        return null
      }
    }
    return real
  } catch {
    return null
  }
}
