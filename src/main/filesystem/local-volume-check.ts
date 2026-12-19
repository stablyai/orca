import { realpath } from 'node:fs/promises'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { spawnProcess } from '@orca/process-host'
import { windowsPowerShellPath } from '@orca/process-host/windows-system-binary'

const TIMEOUT_MS = 5_000
const MAX_OUTPUT_CHARS = 1024 * 1024
// `df -P` columns; the file system name and the mount point may hold spaces.
const DF_LINE = /^(.*?)\s+\d+\s+\d+\s+\d+\s+\d+%\s+(.+)$/
// File systems whose timestamps tell apart two writes in one second (FAT is 2 s, HFS+ 1 s).
const FINE_TIMESTAMPS = new Set(['apfs', 'ntfs', 'refs', 'ext4', 'btrfs', 'xfs'])

/**
 * `network`: another machine's writers are invisible to any open check here. `volume-type`: its
 * timestamps are too coarse for a same-size rewrite to change a file's key.
 */
export type VolumeVerdict = 'ok' | 'network' | 'volume-type'

// Where running probes' PIDs go, so whoever owns this thread can kill them if it ends first.
let childSlots: Int32Array | null = null

/** Probes record their PIDs here while they run (a slot per probe, 0 when free). */
export function recordProbeChildren(slots: Int32Array | null): void {
  childSlots = slots
}

function run(program: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    let child: ChildProcessWithoutNullStreams
    try {
      child = spawnProcess({ program, args, stdio: 'pipe' })
    } catch {
      resolve(null)
      return
    }
    const slot = childSlots && child.pid ? childSlots.indexOf(0) : -1
    if (childSlots && slot !== -1 && child.pid) {
      Atomics.store(childSlots, slot, child.pid)
    }
    let out = ''
    let tooLong = false
    const timer = setTimeout(() => child.kill(), TIMEOUT_MS)
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString()
      if (out.length > MAX_OUTPUT_CHARS) {
        tooLong = true
        child.kill()
      }
    })
    child.stderr.resume()
    for (const stream of [child.stdin, child.stdout, child.stderr]) {
      stream.on('error', () => {})
    }
    const done = (code: number | null): void => {
      clearTimeout(timer)
      if (childSlots && slot !== -1) {
        Atomics.store(childSlots, slot, 0)
      }
      resolve(code === 0 && !tooLong ? out : null)
    }
    child.once('error', () => done(null))
    child.once('close', done)
    child.stdin.end()
  })
}

/** From `mount` output: the file system type and MNT_LOCAL (`local`) of `mountPoint`. */
export function parseMount(
  mountOutput: string,
  mountPoint: string
): { type: string; local: boolean } | null {
  const marker = ` on ${mountPoint} (`
  for (const line of mountOutput.split('\n')) {
    const at = line.indexOf(marker)
    if (at !== -1 && line.endsWith(')')) {
      const options = line.slice(at + marker.length, -1).split(', ')
      return { type: options[0].toLowerCase(), local: options.includes('local') }
    }
  }
  return null
}

export function verdictFor(volume: { type: string; local: boolean } | null): VolumeVerdict | null {
  if (!volume) {
    return null
  }
  if (!volume.local) {
    return 'network'
  }
  return FINE_TIMESTAMPS.has(volume.type) ? 'ok' : 'volume-type'
}

async function volumeOnMac(
  path: string,
  shouldStop: () => boolean
): Promise<{ type: string; local: boolean } | null> {
  const df = await run('/bin/df', ['-P', '--', path])
  const mountPoint = df?.trim().split('\n').at(-1)?.match(DF_LINE)?.[2]
  const mounts = mountPoint && !shouldStop() ? await mountTable() : null
  return mountPoint && mounts !== null ? parseMount(mounts, mountPoint) : null
}

// One `mount` listing, and one probe per Windows drive, for the life of the process using them.
let mounts: Promise<string | null> | null = null
const drives = new Map<string, Promise<{ type: string; local: boolean } | null>>()

function mountTable(): Promise<string | null> {
  mounts ??= run('/sbin/mount', [])
  return mounts
}

const WINDOWS_DRIVE_PREFIX = /^(?:\\\\\?\\)?([A-Za-z]):[\\/]/

export function windowsDriveLetter(filePath: string): string | null {
  return WINDOWS_DRIVE_PREFIX.exec(filePath)?.[1]?.toUpperCase() ?? null
}

async function volumeOnWindows(path: string): Promise<{ type: string; local: boolean } | null> {
  const drive = windowsDriveLetter(path)
  // UNC paths (\\server\share, \\?\UNC\...) and anything without a drive letter are remote.
  if (!drive) {
    return { type: '', local: false }
  }
  let probe = drives.get(drive)
  if (!probe) {
    probe = probeDrive(drive)
    drives.set(drive, probe)
  }
  return probe
}

async function probeDrive(drive: string): Promise<{ type: string; local: boolean } | null> {
  const out = await run(windowsPowerShellPath(), [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    `$d = [System.IO.DriveInfo]::new('${drive}'); "$($d.DriveType)|$($d.DriveFormat)"`
  ])
  const [kind, format] = out?.trim().split('|') ?? []
  return kind && format !== undefined
    ? { type: format.toLowerCase(), local: kind === 'Fixed' || kind === 'Removable' }
    : null
}

/** The worst of several verdicts; unknown counts as a network volume, so nothing on it is touched. */
export function worstVolume(verdicts: (VolumeVerdict | null)[]): VolumeVerdict {
  if (verdicts.includes(null) || verdicts.includes('network')) {
    return 'network'
  }
  return verdicts.includes('volume-type') ? 'volume-type' : 'ok'
}

/**
 * Where `path` really lives (links and junctions resolved): `ok` only on a volume of this machine
 * with fine-grained timestamps. Null when it can't be told.
 */
export async function checkVolume(
  path: string,
  shouldStop: () => boolean = () => false
): Promise<VolumeVerdict | null> {
  const resolved = await realpath(path).catch(() => null)
  if (!resolved) {
    return null
  }
  if (process.platform === 'darwin') {
    return verdictFor(await volumeOnMac(resolved, shouldStop))
  }
  if (process.platform === 'win32') {
    return verdictFor(await volumeOnWindows(resolved))
  }
  return null
}
