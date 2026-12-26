/** Keeps this app version's Bun server for x64 Linux hosts on the desktop, packed as it was downloaded. */
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import { ORCAD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/orcad-distribution/orcad-standalone-executable'
import { parseOrcadServerTarballManifest } from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { normalizeTagToVersion } from '../../../shared/updater/release-channel'
import { BunAotDownloadError } from '../../bun-runtime/bun-aot-runtime-stream'
import { linuxServerSelection } from '../../bun-runtime/linux-server-selection'
import {
  createReleaseFileStore,
  type DownloadedReleaseFile
} from '../../bun-runtime/release-file-store'
import { readOrcadArtifactIdentity } from '../artifact-slots/orcad-artifact-identity'
import { inspectAndExtractTar } from '../updates/orcad-release-tar'

export const BUN_LINUX_SERVER_TARGET = 'linux-x64-glibc' satisfies NodeRuntimeTarget
const ASSET = 'orca-server-bun-linux-x64.tar.zst'
const PACKED = 'server.tar.zst'
const SLOT = 'slot'
const RECORD = 'server.json'
const MIB = 1024 * 1024
/** About twice today's sizes. `free` covers the packed file, the tar and its files, with room left for the user. */
const LIMITS = { packed: 250 * MIB, unpacked: 600 * MIB, free: 1536 * MIB }

const RecordSchema = lazyZodSchema(() =>
  z.object({
    version: z.string().regex(/^\d+\.\d+\.\d+\+[a-f0-9]{12}$/u),
    bunVersion: z.string().min(1),
    /** The slot's folder inside the tar. */
    slotPath: z.string().regex(/^[\w.+-]+\/orcad$/u),
    packedBytes: z.number().int().positive(),
    unpackedBytes: z.number().int().positive(),
    unpackedSha256: z.string().regex(/^[a-f0-9]{64}$/u)
  })
)

/** A whole slot in one compressed tar, which the host unpacks and checks. */
export type PackedOrcadSlot = Pick<
  z.infer<typeof RecordSchema>,
  'slotPath' | 'packedBytes' | 'unpackedBytes' | 'unpackedSha256'
> & { path: string }

export type BunLinuxServer = {
  version: string
  bunVersion: string
  /** Only the slot's marker files; every install must send `packed` instead. */
  slotDir: string
  packed: PackedOrcadSlot
}

const store = createReleaseFileStore({
  dirName: 'bun-linux-server',
  asset: ASSET,
  urlEnv: 'ORCA_BUN_LINUX_SERVER_URL',
  limits: LIMITS,
  isWanted: () => linuxServerSelection() === 'on',
  packedName: PACKED,
  describe
})

export async function findBunLinuxServer(): Promise<BunLinuxServer | null> {
  const dir = store.versionDir()
  try {
    const { version, bunVersion, ...packed } = RecordSchema.parse(
      JSON.parse(await readFile(join(dir, RECORD), 'utf8'))
    )
    const path = join(dir, PACKED)
    return (await stat(path)).size === packed.packedBytes
      ? { version, bunVersion, slotDir: join(dir, SLOT), packed: { ...packed, path } }
      : null
  } catch {
    return null
  }
}

/** For a copy whose bytes a host refused; the next connect downloads it again. */
export const removeBunLinuxServer = store.remove
/** For an install whose switch is off. A download still running stops by itself. */
export const removeAllBunLinuxServers = store.removeAll
export const downloadBunLinuxServer = store.download

/** Unpacks once to prove which build this is, then keeps only the slot's marker files. */
async function describe(options: DownloadedReleaseFile): Promise<void> {
  const { staging, unpackedPath: tarPath, appVersion, signal } = options
  const extracted = join(staging, 'extracted')
  const unpackedBytes = (await stat(tarPath)).size
  await mkdir(extracted)
  await inspectAndExtractTar(tarPath, extracted, signal)
  const [top = '', ...others] = await readdir(extracted)
  const manifest = parseOrcadServerTarballManifest(
    await readFile(join(extracted, top, 'VERSION'), 'utf8')
  )
  const orcadDir = join(extracted, top, 'orcad')
  if (
    others.length > 0 ||
    manifest?.runtime !== 'standalone-bun' ||
    !manifest.bunVersion ||
    manifest.target !== BUN_LINUX_SERVER_TARGET ||
    normalizeTagToVersion(manifest.appVersion) !== appVersion ||
    manifest.orcadVersion !== (await readOrcadArtifactIdentity(orcadDir))
  ) {
    throw new BunAotDownloadError('self_check_failed', 'The download is not this version’s server.')
  }
  const slotDir = join(staging, SLOT)
  await mkdir(slotDir)
  for (const name of await readdir(orcadDir)) {
    if (name.startsWith('.')) {
      await rename(join(orcadDir, name), join(slotDir, name))
    }
  }
  // Marks the folder as a Bun slot; the program itself only travels inside the packed file.
  await writeFile(join(slotDir, ORCAD_STANDALONE_POSIX_EXECUTABLE), '')
  await rm(extracted, { recursive: true, force: true })
  await writeFile(
    join(staging, RECORD),
    JSON.stringify({
      version: manifest.orcadVersion,
      bunVersion: manifest.bunVersion,
      slotPath: `${top}/orcad`,
      packedBytes: (await stat(join(staging, PACKED))).size,
      unpackedBytes,
      unpackedSha256: options.unpackedSha256
    } satisfies z.infer<typeof RecordSchema>)
  )
}
