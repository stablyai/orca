import { runProcess } from '@orca/process-host'
import { windowsPowerShellPath } from '@orca/process-host/windows-system-binary'

const TIMEOUT_MS = 5_000
// `df -P` columns; the file system name and the mount point may hold spaces.
const DF_LINE = /^(.*?)\s+\d+\s+\d+\s+\d+\s+\d+%\s+(.+)$/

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

/** From `mount` output: whether `mountPoint` is mounted with MNT_LOCAL (`local`); null if absent. */
export function parseMountIsLocal(mountOutput: string, mountPoint: string): boolean | null {
  for (const line of mountOutput.split('\n')) {
    const at = line.indexOf(` on ${mountPoint} (`)
    if (at >= 0 && line.endsWith(')')) {
      const options = line.slice(at + ` on ${mountPoint} (`.length, -1).split(', ')
      return options.includes('local')
    }
  }
  return null
}

async function localOnMac(path: string): Promise<boolean | null> {
  const df = await run('/bin/df', ['-P', '--', path])
  const mountPoint = df?.trim().split('\n').at(-1)?.match(DF_LINE)?.[2]
  if (!mountPoint) {
    return null
  }
  const mounts = await run('/sbin/mount', [])
  return mounts === null ? null : parseMountIsLocal(mounts, mountPoint)
}

async function localOnWindows(path: string): Promise<boolean | null> {
  const drive = /^([A-Za-z]):[\\/]/.exec(path)?.[1]
  // UNC paths (\\server\share, \\?\UNC\...) and anything without a drive letter are remote or unknown.
  if (!drive) {
    return false
  }
  const out = await run(windowsPowerShellPath(), [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    `[System.IO.DriveInfo]::new('${drive}').DriveType`
  ])
  const type = out?.trim()
  return type ? type === 'Fixed' || type === 'Removable' : null
}

/**
 * Whether `path` is on a volume of this machine. A network volume's writers on other machines are
 * invisible to any open-file check here. Null when it can't be told.
 */
export async function isOnLocalVolume(path: string): Promise<boolean | null> {
  if (process.platform === 'darwin') {
    return localOnMac(path)
  }
  if (process.platform === 'win32') {
    return localOnWindows(path)
  }
  return null
}
