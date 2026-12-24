import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, type BigIntStats } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { promisify } from 'node:util'

const run = promisify(execFile)
// The /usr/bin/python3 stub on a Mac without developer tools can open an install prompt.
const interpreters =
  process.platform === 'darwin'
    ? [
        '/Library/Developer/CommandLineTools/usr/bin/python3',
        '/Applications/Xcode.app/Contents/Developer/usr/bin/python3'
      ]
    : process.platform === 'linux'
      ? ['/usr/bin/python3']
      : []
const python = interpreters.find((path) => existsSync(path))
export const exchangeAvailable = Boolean(python)
export const exchangeWarning =
  'Inline saving requires Python 3 and atomic file exchange. Add the source folder to Orca to edit this file.'

export function fileIdentity(info: BigIntStats) {
  return [info.dev, info.ino, info.birthtimeNs].join(':')
}

export async function fileVersion(path: string) {
  const info = await lstat(path, { bigint: true })
  return { identity: fileIdentity(info), stamp: [info.dev, info.ino, info.ctimeNs].join(':') }
}

async function matchingMacAttributes(target: string, alternate: string) {
  const read = async (path: string) => {
    const { stdout, stderr } = await run('/usr/bin/xattr', ['-slx', path], {
      encoding: 'buffer',
      timeout: 5000,
      env: { LC_ALL: 'C' }
    })
    return stderr.length ? null : stdout
  }
  try {
    const [a, b] = await Promise.all([read(target), read(alternate)])
    return a !== null && b !== null && a.equals(b)
  } catch {
    return false
  }
}

// Node's rename overwrites the destination. These filesystem operations atomically keep both entries.
const exchange = `
import ctypes, os, sys

def version(path):
    s = os.lstat(path)
    return f'{s.st_dev}:{s.st_ino}:{s.st_ctime_ns}'

def same_attributes(a, b):
    try:
        names = set(os.listxattr(a, follow_symlinks=False))
        return names == set(os.listxattr(b, follow_symlinks=False)) and all(
            os.getxattr(a, name, follow_symlinks=False) == os.getxattr(b, name, follow_symlinks=False)
            for name in names
        )
    except (AttributeError, OSError):
        return False

live, alternate, before, staged, entry = sys.argv[1:]
libc = ctypes.CDLL(None)
RENAME_SWAP = RENAME_EXCHANGE = 2
AT_FDCWD = -100
allowed = sys.platform != 'linux' or same_attributes(live, alternate)
print('ready', flush=True)
if sys.stdin.readline().strip() != 'commit':
    sys.exit(0)
try:
    if os.path.realpath(entry) != live or version(alternate) != staged or version(live) != before:
        print('changed')
    elif not allowed:
        print('permissions')
    else:
        a, b = os.fsencode(live), os.fsencode(alternate)
        if sys.platform == 'darwin':
            result = libc.renamex_np(a, b, RENAME_SWAP)
        else:
            result = libc.renameat2(AT_FDCWD, a, AT_FDCWD, b, RENAME_EXCHANGE)
        if result != 0:
            print('unsupported')
        elif sys.platform == 'linux' and not same_attributes(live, alternate):
            print('unverified')
        else:
            print('swapped')
except FileNotFoundError:
    print('changed')
except AttributeError:
    print('unsupported')
`

export async function exchangeFiles(
  target: string,
  alternate: string,
  before: Awaited<ReturnType<typeof fileVersion>>,
  staged: Awaited<ReturnType<typeof fileVersion>>,
  entry: string,
  authorize?: () => Promise<void>,
  signal?: AbortSignal
) {
  if (!python) {
    return 'unsupported'
  }
  if (process.platform === 'darwin' && !(await matchingMacAttributes(target, alternate))) {
    return 'permissions'
  }
  const execution = run(
    python,
    ['-I', '-S', '-c', exchange, target, alternate, before.stamp, staged.stamp, entry],
    {
      timeout: 5000,
      env: { LC_ALL: 'C' }
    }
  )
  // Start Python before the last ownership check. It cannot exchange anything without a commit.
  const { stdin, stdout } = execution.child
  if (!stdin || !stdout) {
    await execution
    throw new Error(exchangeWarning)
  }
  // A helper that exits first reports its failure through execution.
  stdin.on('error', () => {})
  const ready = await Promise.race([once(stdout, 'data'), execution.then(() => null)])
  if (!ready || String(ready[0]).trim() !== 'ready') {
    stdin.end()
    await execution
    throw new Error(exchangeWarning)
  }
  try {
    await authorize?.()
    signal?.throwIfAborted()
  } catch (error) {
    stdin.end()
    await execution.catch(() => undefined)
    return { refused: error }
  }
  stdin.end('commit\n')
  const outcome = (await execution).stdout.trim().split('\n').at(-1)
  if (
    outcome !== 'swapped' &&
    outcome !== 'unverified' &&
    outcome !== 'changed' &&
    outcome !== 'unsupported' &&
    outcome !== 'permissions'
  ) {
    throw new Error('Could not confirm file exchange.')
  }
  if (
    outcome === 'swapped' &&
    process.platform === 'darwin' &&
    !(await matchingMacAttributes(target, alternate))
  ) {
    return 'unverified'
  }
  return outcome
}
