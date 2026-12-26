/** Keeps this app version's Bun servers for Linux and Mac hosts on the desktop, packed as they were downloaded. */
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
import type { BunLinuxServerTarget } from './bun-linux-server-target'
import { inspectAndExtractTar } from '../updates/orcad-release-tar'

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

const storeFor = (
  target: NodeRuntimeTarget,
  names: { dirName: string; asset: string; urlEnv: string }
) =>
  createReleaseFileStore({
    ...names,
    limits: LIMITS,
    isWanted: () => linuxServerSelection(target) === 'on',
    packedName: PACKED,
    describe: (file) => describe(target, file)
  })

const STORES: Record<BunLinuxServerTarget, ReturnType<typeof storeFor>> = {
  'linux-x64-glibc': storeFor('linux-x64-glibc', {
    dirName: 'bun-linux-server',
    asset: 'orca-server-bun-linux-x64.tar.zst',
    urlEnv: 'ORCA_BUN_LINUX_SERVER_URL'
  }),
  'linux-arm64-glibc': storeFor('linux-arm64-glibc', {
    dirName: 'bun-linux-server-arm64',
    asset: 'orca-server-bun-linux-arm64.tar.zst',
    urlEnv: 'ORCA_BUN_LINUX_SERVER_ARM64_URL'
  }),
  'darwin-arm64': storeFor('darwin-arm64', {
    dirName: 'bun-mac-server-arm64',
    asset: 'orca-server-bun-darwin-arm64.tar.zst',
    urlEnv: 'ORCA_BUN_MAC_SERVER_ARM64_URL'
  }),
  'darwin-x64': storeFor('darwin-x64', {
    dirName: 'bun-mac-server',
    asset: 'orca-server-bun-darwin-x64.tar.zst',
    urlEnv: 'ORCA_BUN_MAC_SERVER_URL'
  })
}

export async function findBunLinuxServer(
  target: BunLinuxServerTarget
): Promise<BunLinuxServer | null> {
  const dir = STORES[target].versionDir()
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
export const removeBunLinuxServer = (target: BunLinuxServerTarget) => STORES[target].remove()
/** For an install whose switch is off. A download still running stops by itself. */
export const removeAllBunLinuxServers = (target: BunLinuxServerTarget) => STORES[target].removeAll()
export const downloadBunLinuxServer = (target: BunLinuxServerTarget) => STORES[target].download()

/** Unpacks once to prove which build this is, then keeps only the slot's marker files. */
async function describe(target: NodeRuntimeTarget, options: DownloadedReleaseFile): Promise<void> {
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
    manifest.target !== target ||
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
