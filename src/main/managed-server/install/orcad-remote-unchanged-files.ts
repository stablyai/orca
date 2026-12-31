/** Fill a private stage with the bundle's unchanged files, copied from a slot already on the host. */
import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, posix } from 'node:path'
import { PassThrough } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { isOrcadExecutableArtifact } from '#shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import {
  execCommand,
  isSshCommandExitError,
  isUnconfirmedSshCommandTermination
} from '../../ssh/remote-exec/remote-exec-command'
import { isSshSessionLimitError } from '../../ssh/connection/ssh-session-limit-error'
import type { OrcadHostTransport } from './orcad-host-transport'
import { hasActiveSshInstallLockHolder } from './remote-install-lock-holder'
import { REMOTE_INSTALL_TIMEOUT_MS } from './remote-deploy-timing'
import {
  ORCAD_INSTALL_MODEL,
  remoteInstallGcPermits,
  remoteInstallVersionDirRegex
} from './remote-install-model'

const NEWEST_SLOT_MARKER = 'ORCA_NEWEST_SLOT'
const COPIES_DONE = 'ORCA_COPIES_DONE'
const MAX_LISTED_FILES = 5_000
// Safe as a bare shell word and in the batch protocol; any other name disables reuse.
const PLAIN_PATH = /^(?!\/)(?!.*(?:^|\/)\.{1,2}(?:\/|$))[A-Za-z0-9._@+/-]+$/u
const FILE_CONCURRENCY = 8
const MAX_BATCH_BYTES = 2 * 1024 * 1024
const MAX_BATCH_FILES = 16

type BundleFile = { path: string; size: number; executable: boolean }

/** `sizes` by path; only a filter, since the copies themselves are hashed. */
type InstalledSlot = { name: string; sizes: ReadonlyMap<string, number> }

/** Appended to the stage command, so a host without another slot costs no extra round trip. */
export function listNewestOtherSlotStatement(slotDir: string): string {
  const complete = quotePosixShell(ORCAD_INSTALL_MODEL.installCompleteFilename)
  return [
    `slot=${quotePosixShell(slotDir)}; newest=;`,
    `for done in "\${slot%/*}"/${ORCAD_INSTALL_MODEL.dirPrefix}-*/${complete}; do`,
    '  other=${done%/*}; [ -f "$done" ] && [ ! -L "$other" ] && [ "$other" != "$slot" ] || continue;',
    '  case "$other" in *.gc-tombstone.*) continue;; esac;',
    `  if [ -z "$newest" ] || [ "$done" -nt "$newest"/${complete} ]; then newest=$other; fi;`,
    'done;',
    `if [ -n "$newest" ]; then printf '%s %s\\n' ${NEWEST_SLOT_MARKER} "\${newest##*/}";`,
    `( cd "$newest" && find . -type f -exec stat -c '%s %n' {} + ) 2>/dev/null | head -n ${MAX_LISTED_FILES}; fi`
  ].join(' ')
}

export function parseNewestOtherSlot(output: string): InstalledSlot | null {
  const lines = output.split(/\r?\n/u)
  const start = lines.findIndex((line) => line.startsWith(`${NEWEST_SLOT_MARKER} `))
  const name = lines[start]?.slice(NEWEST_SLOT_MARKER.length + 1)
  if (
    !name ||
    !remoteInstallVersionDirRegex(ORCAD_INSTALL_MODEL).test(name) ||
    !remoteInstallGcPermits(ORCAD_INSTALL_MODEL, name)
  ) {
    return null
  }
  const sizes = new Map<string, number>()
  for (const line of lines.slice(start + 1)) {
    const match = /^(\d+) \.\/(.+)$/u.exec(line)
    if (match) {
      sizes.set(match[2], Number(match[1]))
    }
  }
  return { name, sizes }
}

/**
 * Reads a line of folders, one batch of paths per line, then a blank line; ending stdin stops after the current batch.
 * Hashes the finished copy, not its source, so a slot that changes or disappears midway cannot pass.
 */
function copyAndHashCommand(sourceDir: string, stageDir: string): string {
  return [
    `src=${quotePosixShell(sourceDir)}; stage=${quotePosixShell(stageDir)}; batches=; stop=;`,
    'IFS= read -r folders; while IFS= read -r batch && [ -n "$batch" ]; do batches="$batches$batch|"; done;',
    // sh gives background jobs an empty stdin, so they need it as another descriptor.
    `trap 'stop=1' USR1; exec 3<&0; ( read -r _ <&3; kill -USR1 $$ ) & waiter=$!;`,
    // The upload creates the same folders at the same time; only mkdir -p tolerates that.
    'set -f; cd "$stage" && mkdir -p -- $folders;',
    `IFS='|'; for batch in $batches; do`,
    `  [ -z "$stop" ] || break; IFS=' '; set -- $batch; IFS='|';`,
    '  cd "$src" && cp --parents -- "$@" "$stage"; cd "$stage" || break;',
    '  chmod u+rw -- "$@"; sha256sum -- "$@";',
    `  for f in "$@"; do [ ! -x "$f" ] || printf 'x  %s\\n' "$f"; done;`,
    `done 2>/dev/null; kill "$waiter" 2>/dev/null; echo ${COPIES_DONE}`
  ].join(' ')
}

/** Input for the command above. Largest first; small batches keep the wait short once the parallel upload has finished. */
function copyBatches(files: readonly BundleFile[]): string {
  const batches: string[][] = []
  let bytes = Infinity
  for (const { path, size } of files.toSorted((a, b) => b.size - a.size)) {
    if (bytes + size > MAX_BATCH_BYTES || (batches.at(-1)?.length ?? 0) >= MAX_BATCH_FILES) {
      batches.push([])
      bytes = 0
    }
    batches.at(-1)?.push(path)
    bytes += size
  }
  const folders = new Set(files.map(({ path }) => posix.dirname(path)))
  return `${[[...folders], ...batches].map((line) => line.join(' ')).join('\n')}\n\n`
}

/** Paths whose copy has the bundle's exact bytes and the execute bit a full upload would give it. */
function verifiedCopies(
  output: string,
  expected: readonly (BundleFile & { sha256: string })[]
): Set<string> {
  const lines = output.trimEnd().split(/\r?\n/u)
  if (lines.at(-1) !== COPIES_DONE) {
    return new Set()
  }
  const reported = new Set(lines)
  return new Set(
    expected
      .filter(
        ({ path, sha256, executable }) =>
          reported.has(`${sha256}  ${path}`) && reported.has(`x  ${path}`) === executable
      )
      .map(({ path }) => path)
  )
}

/** Null when the bundle holds anything but plainly named files, which keeps the full upload's rules. */
async function listBundle(root: string): Promise<BundleFile[] | null> {
  const files: BundleFile[] = []
  const walk = async (prefix: string): Promise<boolean> => {
    const entries = await readdir(join(root, prefix), { withFileTypes: true })
    for (const entry of entries) {
      const path = `${prefix}${entry.name}`
      if (!PLAIN_PATH.test(path)) {
        return false
      }
      if (entry.isDirectory()) {
        if (!(await walk(`${path}/`))) {
          return false
        }
        continue
      }
      if (!entry.isFile()) {
        return false
      }
      const { size, mode } = await lstat(join(root, path))
      // Windows clients see no execute bits; the install adds them back to these files.
      const executable =
        (mode & 0o100) !== 0 || isOrcadExecutableArtifact(path) || path.startsWith('agent-browser-')
      files.push({ path, size, executable })
    }
    return entries.length > 0
  }
  return (await walk('')) ? files : null
}

/** True when the command reported its exit, or the host refused to start it. */
function endedOnHost(error: unknown): boolean {
  return (
    !isUnconfirmedSshCommandTermination(error) &&
    (isSshCommandExitError(error) || isSshSessionLimitError(error))
  )
}

async function sha256File(path: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash('sha256')
  await pipeline(createReadStream(path), hash, { signal })
  return hash.digest('hex')
}

/**
 * Uploads files the slot cannot have while the host copies and hashes the rest, then uploads any
 * copy that did not verify. On any doubt the whole bundle goes over whatever was staged.
 */
export async function uploadReusingInstalledSlot(options: {
  conn: OrcadHostTransport
  localDir: string
  slot: InstalledSlot
  slotDir: string
  stageDir: string
  upload: (localDir: string) => Promise<void>
  signal?: AbortSignal
}): Promise<void> {
  const { conn, localDir, slot, signal, upload } = options
  // Set when a host command's end is unknown: its late writes could replace newer bytes.
  let hostMayStillWrite = false
  const scratch = await mkdtemp(join(tmpdir(), 'orca-server-upload-')).catch(() => null)
  try {
    if (scratch && (await uploadInParts(scratch))) {
      return
    }
  } catch (error) {
    if (signal?.aborted || hostMayStillWrite) {
      throw error
    }
    const reason = String(error).slice(0, 300)
    console.warn('[orcad-install] Could not reuse installed files; uploading them all.', reason)
  } finally {
    if (scratch) {
      await rm(scratch, { recursive: true, force: true }).catch(() => {})
    }
  }
  await upload(localDir)

  async function uploadInParts(scratchDir: string): Promise<boolean> {
    const files = await listBundle(localDir)
    const candidates = files?.filter(({ path, size }) => slot.sizes.get(path) === size) ?? []
    if (!files || candidates.length === 0) {
      return false
    }
    const candidatePaths = new Set(candidates.map(({ path }) => path))
    // Kept open while the upload runs: copying past its end would delay a fast link.
    const copyInput = new PassThrough()
    copyInput.write(copyBatches(candidates))
    if (hasActiveSshInstallLockHolder(conn)) {
      const copied = await copyCandidates(candidates, copyInput)
        .finally(() => copyInput.end())
        .catch((error) => {
          if (hostMayStillWrite || signal?.aborted) {
            throw error
          }
          return new Set<string>()
        })
      await uploadOnly(
        join(scratchDir, 'changed'),
        files.filter(({ path }) => !copied.has(path))
      )
      return true
    }
    const settled = await Promise.allSettled([
      uploadOnly(
        join(scratchDir, 'changed'),
        files.filter(({ path }) => !candidatePaths.has(path))
      ).finally(() => copyInput.end()),
      copyCandidates(candidates, copyInput)
    ])
    // Both must have ended before anything else writes to the stage.
    const failures = settled.flatMap((part) => (part.status === 'rejected' ? [part.reason] : []))
    if (hostMayStillWrite || settled[0].status === 'rejected') {
      throw failures.find(isUnconfirmedSshCommandTermination) ?? failures[0]
    }
    const copied = settled[1].status === 'fulfilled' ? settled[1].value : new Set<string>()
    await uploadOnly(
      join(scratchDir, 'unverified'),
      candidates.filter(({ path }) => !copied.has(path))
    )
    return true
  }

  async function copyCandidates(
    candidates: readonly BundleFile[],
    stdin: PassThrough
  ): Promise<Set<string>> {
    const hashes = mapWithConcurrency(candidates, FILE_CONCURRENCY, async (file) => ({
      ...file,
      sha256: await sha256File(join(localDir, file.path), signal)
    }))
    // Handled below; the host command must end before a failed local read is reported.
    hashes.catch(() => {})
    const output = await onHost(() =>
      execCommand(conn, copyAndHashCommand(options.slotDir, options.stageDir), {
        signal,
        stdin,
        timeoutMs: REMOTE_INSTALL_TIMEOUT_MS
      })
    )
    return verifiedCopies(output, await hashes)
  }

  async function uploadOnly(part: string, files: readonly BundleFile[]): Promise<void> {
    if (files.length === 0) {
      return
    }
    await mapWithConcurrency(files, FILE_CONCURRENCY, async ({ path }) => {
      await mkdir(dirname(join(part, path)), { recursive: true })
      await copyFile(join(localDir, path), join(part, path), constants.COPYFILE_FICLONE)
    })
    await onHost(() => upload(part))
  }

  async function onHost<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (error) {
      hostMayStillWrite ||= !endedOnHost(error)
      throw error
    }
  }
}
