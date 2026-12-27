/** Keeps this app version's Bun server for x64 Linux hosts on the desktop, packed as it was downloaded. */
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { isPrereleaseAppVersion } from '../../../shared/app-lifecycle/identity/app-version'
import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import { ORCAD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/orcad-distribution/orcad-standalone-executable'
import { parseOrcadServerTarballManifest } from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { normalizeTagToVersion } from '../../../shared/updater/release-channel'
import { releaseAssetUrl } from '../../runtime/bun-aot-runtime-download'
import { BunAotDownloadError } from '../../runtime/bun-aot-runtime-stream'
import { throwIfUnwanted, withDownloadedDaemonJit } from '../../runtime/daemon-jit-download'
import { linuxServerSelection } from '../../runtime/linux-server-selection'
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
const RETRY_AFTER_MS = 10 * 60_000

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

const storeRoot = (): string => join(getAppEnvironment().getPath('userData'), 'bun-linux-server')
const versionDir = (): string =>
  join(storeRoot(), normalizeTagToVersion(getAppEnvironment().getVersion()))

export async function findBunLinuxServer(): Promise<BunLinuxServer | null> {
  const dir = versionDir()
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
export async function removeBunLinuxServer(): Promise<void> {
  await rm(versionDir(), { recursive: true, force: true })
}

/** For an install whose switch is off. A download still running stops by itself. */
export async function removeAllBunLinuxServers(): Promise<void> {
  await rm(storeRoot(), { recursive: true, force: true })
}

const urlOverride = (): string | undefined => process.env.ORCA_BUN_LINUX_SERVER_URL?.trim()

let running: Promise<{ downloadedBytes: number }> | null = null
let retryAt = 0

/** One download at a time, and none for a while after a failure. Null means none is due: only full releases carry the file. */
export function downloadBunLinuxServer(): Promise<{ downloadedBytes: number }> | null {
  if (
    (!running && Date.now() < retryAt) ||
    (!urlOverride() && isPrereleaseAppVersion(getAppEnvironment().getVersion()))
  ) {
    return null
  }
  running ??= install()
    .catch((error: unknown) => {
      retryAt = Date.now() + RETRY_AFTER_MS
      throw error
    })
    .finally(() => {
      running = null
    })
  return running
}

async function install(): Promise<{ downloadedBytes: number }> {
  const environment = getAppEnvironment()
  const appVersion = normalizeTagToVersion(environment.getVersion())
  const root = storeRoot()
  const staging = join(root, `.staging-${randomUUID()}`)
  const stop = new AbortController()
  environment.onWillQuit(() => stop.abort())
  // Another running instance may be downloading here, so only finished older versions and day-old leftovers go.
  await removeOldEntries(root, appVersion)
  await mkdir(staging, { recursive: true, mode: 0o700 })
  try {
    const isWanted = (): boolean => linuxServerSelection() === 'on'
    return await withDownloadedDaemonJit(
      {
        url: urlOverride() || releaseAssetUrl(appVersion, ASSET),
        signal: stop.signal,
        isWanted,
        limits: LIMITS,
        keepPackedAt: join(staging, PACKED)
      },
      join(staging, 'download'),
      async (tarPath, signal, unpackedSha256) => {
        await describe({ staging, tarPath, unpackedSha256, appVersion, signal })
        throwIfUnwanted({ isWanted }, signal)
        await removeBunLinuxServer()
        await rename(staging, join(root, appVersion))
      }
    )
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}

/** Unpacks once to prove which build this is, then keeps only the slot's marker files. */
async function describe(options: {
  staging: string
  tarPath: string
  unpackedSha256: string
  appVersion: string
  signal: AbortSignal
}): Promise<void> {
  const { staging, tarPath, appVersion, signal } = options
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

async function removeOldEntries(root: string, appVersion: string): Promise<void> {
  const dayAgo = Date.now() - 24 * 60 * 60_000
  for (const name of await readdir(root).catch((): string[] => [])) {
    const path = join(root, name)
    const isLeftover =
      !name.startsWith('.staging-') ||
      (await stat(path).then(
        ({ mtimeMs }) => mtimeMs < dayAgo,
        () => false
      ))
    if (name !== appVersion && isLeftover) {
      await rm(path, { recursive: true, force: true }).catch(() => {})
    }
  }
}
