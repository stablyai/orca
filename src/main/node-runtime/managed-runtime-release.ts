// Launch reads use receipts and member sizes; full hashing belongs to installation.

import { type Dirent, lstatSync, readFileSync, readdirSync } from 'node:fs'
import { lstat, readFile, readdir, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import type { ProviderProcessExit } from '../provider-process/managed-provider-process'
import type { ArchiveDigest } from './runtime-archive-download'

export type ManagedRuntimeMember = { path: string; sha256: string; bytes: number }

export type ManagedRuntimePin = {
  version: string
  url: string
  archiveBytes: number
} & ArchiveDigest &
  (
    | {
        /** `file`: the download is the single member itself, not a zip. */
        format?: 'zip' | 'file'
        members: readonly ManagedRuntimeMember[]
      }
    | {
        /** Only the archive's hash is published; it vouches for every file, and these must be executable.
         *  `file`: the download is the one executable itself. */
        format: 'tar.gz' | 'zip' | 'file'
        executables: readonly string[]
      }
  )

export type ManagedRuntime = {
  label: string
  root(dataDirectory: string): string
  /** Select the feed before pin() using the newest whole version or oldest repair target.
   *  null means absent, undefined means unreadable. */
  noteInstalled?(version: string | null | undefined): void
  pin(): ManagedRuntimePin | null
  pinWithFreshness?(): { value: ManagedRuntimePin | null; fresh: boolean }
  /** Runtimes that follow a published latest release look it up here; pin() answers from it. */
  refreshPin?(signal?: AbortSignal): Promise<void>
  /** Marks any cached pin stale so the next refreshPin looks up again, keeping the last pin until it answers.
   *  False, and nothing marked, when a lookup (running or failed too) began within `unlessAskedWithinMs`. */
  invalidatePin?(unlessAskedWithinMs?: number): boolean
  /** An installed copy older than pin() is brought up to it without a click, as this build ships it. */
  updatesToPin?: true
  /** Validate startup without user credentials before publishing/reusing this pinned copy. */
  validate?(folder: string, pin: ManagedRuntimePin, signal: AbortSignal): Promise<void>
  /** Add files the unpacked release needs before it is checked and published, e.g. a second command name. */
  prepare?(folder: string, pin: ManagedRuntimePin): Promise<void>
}

/** A managed runtime that is an agent CLI, and where its command sits in a release. */
export type ManagedAgentCli = {
  runtime: ManagedRuntime
  /** Whether this host has a build to download. */
  available: () => boolean
  executable: (folder: string) => string
}

const serverUseListeners = new Set<(agent: string) => void>()
/** Told each time a chat starts on Orca's installed server, so an update that failed is retried on use. */
export function onManagedServerUse(listener: (agent: string) => void): () => void {
  serverUseListeners.add(listener)
  return () => serverUseListeners.delete(listener)
}
/** A launch resolved to `version` of Orca's `runtime`; only runtimes that follow their pin listen. */
export function noteManagedServerUse(
  agent: string,
  runtime: ManagedRuntime | undefined,
  version: string | undefined
): void {
  if (version !== undefined && runtime?.updatesToPin) {
    serverUseListeners.forEach((listener) => listener(agent))
  }
}

/** The download's digest names the release, so a republished build is never mistaken for it. */
export function runtimeReleaseId(pin: ArchiveDigest): string {
  return 'archiveSha512' in pin ? pin.archiveSha512 : pin.archiveSha256
}

/** What a failed start check observed; the installer words it for the user. */
export type ManagedRuntimeStartFailure =
  | { kind: 'timeout'; timeoutMs: number }
  | { kind: 'exit'; exit: ProviderProcessExit; stderr: string }
  | { kind: 'version'; answered: string; expected: string }

export class ManagedRuntimeStartError extends Error {
  constructor(
    message: string,
    readonly failure: ManagedRuntimeStartFailure | null,
    options?: ErrorOptions
  ) {
    super(message, options)
    this.name = 'ManagedRuntimeStartError'
  }
}

export const RUNTIME_REPAIR_SUFFIX = '.repair'
export const RUNTIME_RELEASE_RECEIPT = '.install-complete.json'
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

type InstalledRuntimeRelease = {
  folder: string
  version: string
  current: boolean
}

type ReleaseRead = { releaseId: string } | 'broken' | 'unreadable'

export type InstalledRuntimeReleases = {
  /** Prefer the whole pinned release, then newest whole fallback; ignore staging, links and partial copies. */
  release: InstalledRuntimeRelease | null
  broken: string[]
  unreadable: boolean
}

export function resolveInstalledRuntimeRelease(
  root: string,
  /** Or what answers it from the installed version (see `noteInstalled`). */
  pinned:
    | ManagedRuntimePin
    | null
    | ((newest: string | null | undefined) => ManagedRuntimePin | null)
): InstalledRuntimeReleases {
  const pinFor = (newest: string | null | undefined) =>
    typeof pinned === 'function' ? pinned(newest) : pinned
  let entries: Dirent[]
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch (error) {
    const unreadable = !isDefinitiveAbsence(error)
    pinFor(unreadable ? undefined : null)
    return { release: null, broken: [], unreadable }
  }
  const reads = entries
    .filter(({ name }) => !name.startsWith('.'))
    .map((entry) => {
      const read = readRelease(join(root, entry.name), entry.name)
      const directory = entry.isDirectory()
      const marker = directory && read === 'broken' && entry.name.endsWith(RUNTIME_REPAIR_SUFFIX)
      const name = marker ? entry.name.slice(0, -RUNTIME_REPAIR_SUFFIX.length) : entry.name
      return { name, read, directory }
    })
  const releases = reads.flatMap(({ name, read }) =>
    typeof read === 'object' ? [{ name, releaseId: read.releaseId }] : []
  )
  const unreadable = reads.some(({ read }) => read === 'unreadable')
  const newest = releases.sort((a, b) => VERSION_ORDER.compare(b.name, a.name))[0]
  // A stray file or partial newer download must never opt an older copy into a major upgrade.
  const installed =
    newest?.name ??
    reads
      .filter(({ directory }) => directory)
      .map(({ name }) => name)
      .filter((name) => /^\d+\.\d+\.\d+$/.test(name))
      .sort(VERSION_ORDER.compare)[0]
  const pin = pinFor(unreadable ? undefined : (installed ?? null))
  const current = releases.find(
    (release) => release.name === pin?.version && release.releaseId === runtimeReleaseId(pin)
  )
  const chosen = current ?? newest
  return {
    release: chosen
      ? { folder: join(root, chosen.name), version: chosen.name, current: chosen === current }
      : null,
    broken: reads.filter(({ read }) => read === 'broken').map(({ name }) => name),
    unreadable
  }
}

/** Whether `root` may hold a published release; an unreadable one may, so callers fail closed. */
export async function runtimeReleaseMayBePublished(root: string): Promise<boolean> {
  let names: string[]
  try {
    names = await readdir(root)
  } catch (error) {
    return !isDefinitiveAbsence(error)
  }
  const receipts = await Promise.all(
    names
      .filter((name) => !name.startsWith('.'))
      .map((name) =>
        lstat(join(root, name, RUNTIME_RELEASE_RECEIPT)).then(
          (receipt) => receipt.isFile(),
          (error: unknown) => !isDefinitiveAbsence(error)
        )
      )
  )
  return receipts.some(Boolean)
}

/** Write before atomic rename so published releases cannot carry partial receipts. */
export async function writeRuntimeReleaseReceipt(
  folder: string,
  pin: ManagedRuntimePin
): Promise<void> {
  const receipt: z.infer<typeof runtimeReleaseReceiptSchema> = {
    releaseId: runtimeReleaseId(pin),
    version: pin.version,
    platform: process.platform,
    arch: process.arch,
    members: await receiptMembers(folder, pin)
  }
  await writeFile(join(folder, RUNTIME_RELEASE_RECEIPT), JSON.stringify(receipt), { flag: 'wx' })
}

// An archive without published member hashes records the sizes its executables extracted to.
async function receiptMembers(
  folder: string,
  pin: ManagedRuntimePin
): Promise<{ path: string; bytes: number }[]> {
  if ('members' in pin) {
    return pin.members.map(({ path, bytes }) => ({ path, bytes }))
  }
  return Promise.all(
    pin.executables.map(async (path) => ({
      path,
      bytes: (await lstat(join(folder, ...path.split('/')))).size
    }))
  )
}

/** A release's receipt, or null when it has none that parses. */
export async function readReleaseReceipt(
  folder: string
): Promise<{ version: string; fileNames: string[] } | null> {
  const text = await readFile(join(folder, RUNTIME_RELEASE_RECEIPT), 'utf8').catch(() => 'null')
  const receipt = runtimeReleaseReceiptSchema.safeParse(parseJson(text))
  return receipt.success
    ? {
        version: receipt.data.version,
        fileNames: receipt.data.members.map((member) => basename(member.path))
      }
    : null
}

function readRelease(folder: string, version: string): ReleaseRead {
  try {
    const receiptPath = join(folder, RUNTIME_RELEASE_RECEIPT)
    const stat = lstatSync(receiptPath)
    if (!lstatSync(folder).isDirectory() || !stat.isFile() || stat.size > RECEIPT_MAX_BYTES) {
      return 'broken'
    }
    const receipt = runtimeReleaseReceiptSchema.safeParse(
      parseJson(readFileSync(receiptPath, 'utf8'))
    )
    const whole =
      receipt.success &&
      receipt.data.version === version &&
      receipt.data.platform === process.platform &&
      receipt.data.arch === process.arch &&
      receipt.data.members.every((member) => {
        const segments = member.path.split('/')
        if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
          return false
        }
        const file = lstatSync(join(folder, ...segments))
        return (
          file.isFile() &&
          file.size === member.bytes &&
          (process.platform === 'win32' || (file.mode & 0o111) !== 0)
        )
      })
    return whole ? { releaseId: receipt.data.releaseId } : 'broken'
  } catch (error) {
    return isDefinitiveAbsence(error) ? 'broken' : 'unreadable'
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
