import { realpath } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import { windowsPowerShellPath } from '@orca/process-host/windows-system-binary'

const TIMEOUT_MS = 5_000
// `df -P` columns; the file system name and the mount point may hold spaces.
const DF_LINE = /^(.*?)\s+\d+\s+\d+\s+\d+\s+\d+%\s+(.+)$/
// File systems whose timestamps tell apart two writes in one second (FAT is 2 s, HFS+ 1 s).
const FINE_TIMESTAMPS = new Set(['apfs', 'ntfs', 'refs', 'ext4', 'btrfs', 'xfs'])

/**
 * `network`: another machine's writers are invisible to any open check here. `volume-type`: its
 * timestamps are too coarse for a same-size rewrite to change a file's key.
 */
export type VolumeVerdict = 'ok' | 'network' | 'volume-type'

async function run(program: string, args: string[]): Promise<string | null> {
  const result = await runProcess({
    program,
    args,
    timeoutMs: TIMEOUT_MS,
    maxOutputBytes: 1024 * 1024
  }).catch(() => null)
  return result && !result.timedOut && !result.outputTruncated && result.code === 0
    ? result.stdout
    : null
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

async function volumeOnWindows(path: string): Promise<{ type: string; local: boolean } | null> {
  const drive = /^([A-Za-z]):[\\/]/.exec(path)?.[1]?.toUpperCase()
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
