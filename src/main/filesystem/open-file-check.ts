import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'

// Past these the answer is "can't tell": a slow check must not hold a launch.
const LSOF_TIMEOUT_MS = 5_000
const LSOF_ARGS_BYTES = 256 * 1024
// libuv opens with no sharing under this flag, which Windows refuses while any handle is open.
const WINDOWS_EXCLUSIVE_OPEN = 0x10000000

type Target = { path: string; ino: bigint }

// Matched by inode: lsof escapes unusual characters in the names it prints. It exits 0 when every
// file is open, 1 with output when some are, and 1 with no output when none are; anything on
// stderr means it failed or skipped something. Processes of other users are invisible to it, so
// callers also keep files others could write.
async function openOnMac(
  targets: Target[],
  shouldStop: () => boolean,
  signal?: AbortSignal
): Promise<Set<string> | null> {
  // Batched well under ARG_MAX (1 MiB on macOS), so a long list never fails to start.
  const found = new Set<string>()
  let batch: Target[] = []
  let bytes = 0
  for (const target of [...targets, null]) {
    if (target === null || (batch.length > 0 && bytes + target.path.length > LSOF_ARGS_BYTES)) {
      const open = shouldStop() ? null : await openOnMacBatch(batch, signal)
      if (!open) {
        return null
      }
      open.forEach((path) => found.add(path))
      batch = []
      bytes = 0
    }
    if (target !== null) {
      batch.push(target)
      bytes += target.path.length + 1
    }
  }
  return found
}

async function openOnMacBatch(
  targets: Target[],
  signal: AbortSignal | undefined
): Promise<Set<string> | null> {
  if (targets.length === 0) {
    return new Set()
  }
  const result = await runProcess({
    program: '/usr/sbin/lsof',
    // Warnings left on: any complaint means the answer is incomplete.
    args: ['-F', 'i', '--', ...targets.map((target) => target.path)],
    timeoutMs: LSOF_TIMEOUT_MS,
    maxOutputBytes: 4 * 1024 * 1024,
    // A caller that stops meanwhile gets lsof killed rather than waited for.
    signal
  }).catch(() => null)
  if (!result || result.timedOut || result.outputTruncated || signal?.aborted) {
    return null
  }
  const inodes = new Set(
    result.stdout
      .split('\n')
      .filter((line) => /^i\d+$/.test(line))
      .map((line) => BigInt(line.slice(1)))
  )
  const found = new Set(
    targets.filter((target) => inodes.has(target.ino)).map((target) => target.path)
  )
  if (result.stderr.trim() !== '') {
    return null
  }
  if (result.code === 1 && result.stdout.trim() === '') {
    return found
  }
  // An answer that names none of the files is unknown.
  return (result.code === 0 || result.code === 1) && found.size > 0 ? found : null
}

// Opening exclusively for an instant: a Codex opening that same file then gets a sharing error
// for that one start.
async function openOnWindows(
  targets: Target[],
  shouldStop: () => boolean
): Promise<Set<string> | null> {
  const found = new Set<string>()
  for (const { path } of targets) {
    if (shouldStop()) {
      return null
    }
    try {
      await (await open(path, constants.O_RDONLY | WINDOWS_EXCLUSIVE_OPEN)).close()
    } catch (error) {
      if (errnoCodeOrUnknown(error) !== 'ENOENT') {
        found.add(path)
      }
    }
  }
  return found
}

// A file that's gone can't be open; one Orca can't look up makes the answer unknown. One with
// another name counts as open unasked: that name may be a live Codex's, which a probe would disturb.
async function resolveTargets(
  files: string[],
  shouldStop: () => boolean
): Promise<{ targets: Target[]; original: Map<string, string>; linked: string[] } | null> {
  const targets: Target[] = []
  const original = new Map<string, string>()
  const linked: string[] = []
  for (const file of files) {
    // A stopped caller's answer is thrown away: nothing more is looked up for it.
    if (shouldStop()) {
      return null
    }
    try {
      const path = await realpath(file)
      if (shouldStop()) {
        return null
      }
      const stats = await lstat(path, { bigint: true })
      if (stats.isFile() && stats.nlink > 1n) {
        linked.push(file)
      } else if (stats.isFile()) {
        targets.push({ path, ino: stats.ino })
        original.set(path, file)
      }
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        return null
      }
    }
  }
  return { targets, original, linked }
}

async function findFiles(
  files: string[],
  check: (
    targets: Target[],
    shouldStop: () => boolean,
    signal?: AbortSignal
  ) => Promise<Set<string> | null>,
  shouldStop: () => boolean,
  signal?: AbortSignal
): Promise<Set<string> | null> {
  const resolved = await resolveTargets(files, shouldStop)
  if (!resolved) {
    return null
  }
  if (resolved.targets.length === 0) {
    return new Set(resolved.linked)
  }
  const found = await check(resolved.targets, shouldStop, signal)
  return (
    found &&
    new Set([...resolved.linked, ...[...found].map((path) => resolved.original.get(path) ?? path)])
  )
}

// Linux can't be told reliably: an undumpable process (Codex is one) hides its descriptors, and
// another PID or mount namespace hides the process itself. Bun on Windows ignores the no-sharing
// flag and opens a held file anyway. So the answer there is always unknown.
export function canFindOpenFiles(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'darwin' || (platform === 'win32' && !process.versions.bun)
}

function openOnThisPlatform(): (
  targets: Target[],
  shouldStop: () => boolean,
  signal?: AbortSignal
) => Promise<Set<string> | null> {
  if (!canFindOpenFiles()) {
    return async () => null
  }
  return process.platform === 'win32' ? openOnWindows : openOnMac
}

/**
 * Which of `files` some process has open, or might through another hard link; null when that can't
 * be told, or when `shouldStop` turned true meanwhile.
 */
export async function findOpenFiles(
  files: string[],
  options: { shouldStop?: () => boolean; signal?: AbortSignal } = {}
): Promise<Set<string> | null> {
  const shouldStop = (): boolean => !!options.shouldStop?.() || !!options.signal?.aborted
  const open = await findFiles(files, openOnThisPlatform(), shouldStop, options.signal)
  return shouldStop() ? null : open
}
