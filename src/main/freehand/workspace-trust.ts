import { randomUUID } from 'node:crypto'
import {
  lstat,
  mkdir,
  readFile,
  readlink,
  realpath,
  rename,
  unlink,
  writeFile
} from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { parse as parseJsonc, type ParseError } from 'jsonc-parser'
import { runProcess, spawnProcess } from '@orca/process-host'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { editJsoncPath } from '#shared/json/jsonc-edit'
import { splitByteOrderMark } from '#shared/text/byte-order-mark'

/** freehand's trust key for a folder: its `git rev-parse --show-toplevel`, else the folder itself. */
export async function resolveFreehandTrustRoot(workspacePath: string): Promise<string> {
  const folder = await realpath(workspacePath).catch(() => resolve(workspacePath))
  const git = await runProcess({
    program: 'git',
    args: ['rev-parse', '--show-toplevel'],
    cwd: folder,
    timeoutMs: 5_000
  }).catch(() => null)
  const root = git?.code === 0 ? git.stdout.trim() : ''
  return root || folder
}

/** A symlinked config.json keeps its link: the write lands on the file the link points at. */
async function freehandConfigTarget(configPath: string): Promise<string> {
  try {
    const info = await lstat(configPath)
    if (!info.isSymbolicLink()) {
      return configPath
    }
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return configPath
    }
    throw error
  }
  try {
    return await realpath(configPath)
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  }
  const seen = new Set<string>([configPath])
  let current = configPath
  for (let depth = 0; depth < 40; depth += 1) {
    let link: string
    try {
      link = await readlink(current)
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return current
      }
      throw error
    }
    const parent = await realpath(dirname(current)).catch(() => dirname(current))
    const next = resolve(parent, link)
    if (seen.has(next)) {
      throw new Error(`Symbolic link loop resolving Freehand config ${configPath}`)
    }
    seen.add(next)
    current = next
    try {
      if (!(await lstat(current)).isSymbolicLink()) {
        return current
      }
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return current
      }
      throw error
    }
  }
  throw new Error(`Too many levels of symbolic links resolving Freehand config ${configPath}`)
}

type HeldConfigLock = { release: () => Promise<void> }

// FreeHand serializes config writes with an exclusive flock on config.lock. Node has no flock, so
// the read-modify-write runs while a small helper program holds the same lock.
const FREEHAND_LOCK_HELPERS: readonly { program: string; args: (lockPath: string) => string[] }[] =
  [
    {
      program: 'perl',
      args: (lockPath) => [
        '-e',
        'use Fcntl qw(:flock); $| = 1; open(my $f, ">>", $ARGV[0]) or exit 1; flock($f, 2) or exit 1; print "ready\\n"; <STDIN>;',
        lockPath
      ]
    },
    {
      program: 'flock',
      args: (lockPath) => ['-x', lockPath, 'sh', '-c', 'printf "ready\\n"; cat >/dev/null']
    },
    {
      program: 'python3',
      args: (lockPath) => [
        '-c',
        'import fcntl, sys\nlock = open(sys.argv[1], "a+")\nfcntl.flock(lock, fcntl.LOCK_EX)\nprint("ready", flush=True)\nsys.stdin.read()\n',
        lockPath
      ]
    }
  ]

const FREEHAND_LOCK_READY_TIMEOUT_MS = 2_000

function waitForReadyLine(
  child: ChildProcessWithoutNullStreams,
  timeoutMs: number
): Promise<boolean> {
  return new Promise((resolveReady) => {
    let settled = false
    let buffered = ''
    const finish = (ready: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      child.stdout.off('data', onData)
      child.off('error', onFail)
      child.off('exit', onFail)
      resolveReady(ready)
    }
    const onData = (chunk: Buffer | string): void => {
      buffered += String(chunk)
      if (buffered.includes('ready')) {
        finish(true)
      }
    }
    const onFail = (): void => finish(false)
    const timer = setTimeout(() => finish(false), timeoutMs)
    child.stdout.on('data', onData)
    child.once('error', onFail)
    child.once('exit', onFail)
  })
}

async function releaseHeldConfigLock(child: ChildProcessWithoutNullStreams): Promise<void> {
  child.stdin.end()
  await new Promise<void>((resolveRelease) => {
    const timer = setTimeout(() => {
      child.kill()
      resolveRelease()
    }, 2_000)
    child.once('close', () => {
      clearTimeout(timer)
      resolveRelease()
    })
  })
}

async function holdFreehandConfigLock(freehandHome: string): Promise<HeldConfigLock | null> {
  // FreeHand refuses native Windows, so there is no flock to join there.
  if (process.platform === 'win32') {
    return null
  }
  const lockPath = join(freehandHome, 'config.lock')
  await mkdir(freehandHome, { recursive: true, mode: 0o700 })
  for (const helper of FREEHAND_LOCK_HELPERS) {
    let child: ChildProcessWithoutNullStreams
    try {
      child = spawnProcess({ program: helper.program, args: helper.args(lockPath), stdio: 'pipe' })
    } catch {
      continue
    }
    if (await waitForReadyLine(child, FREEHAND_LOCK_READY_TIMEOUT_MS)) {
      return { release: () => releaseHeldConfigLock(child) }
    }
    child.kill()
  }
  return null
}

const freehandConfigQueues = new Map<string, Promise<void>>()

/** Serializes read–modify–write cycles per config file, so two grants cannot drop one another. */
function queueFreehandConfigWrite<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = freehandConfigQueues.get(key) ?? Promise.resolve()
  const result = previous.then(work, work)
  const settled = result.then(
    () => undefined,
    () => undefined
  )
  freehandConfigQueues.set(key, settled)
  void settled.then(() => {
    if (freehandConfigQueues.get(key) === settled) {
      freehandConfigQueues.delete(key)
    }
  })
  return result
}

/** freehand records trust per repository root, under `projects` in $FREEHAND_HOME/config.json.
 *  Resolves true when the folder is trusted afterwards, false when the grant was skipped or failed. */
export async function markFreehandWorkspaceTrusted(
  freehandHome: string,
  trustRoot: string
): Promise<boolean> {
  try {
    // Resolve the home folder too, so two homes that are one directory through a symlink share a queue.
    const home = await realpath(freehandHome).catch(() => freehandHome)
    const target = await freehandConfigTarget(join(home, 'config.json'))
    return await queueFreehandConfigWrite(target, async () => {
      const lock = await holdFreehandConfigLock(home).catch(() => null)
      if (!lock) {
        // Without freehand's own lock a write could overwrite a concurrent save; let freehand ask.
        return false
      }
      try {
        return await grantFreehandTrust(target, trustRoot)
      } catch (error) {
        console.warn('[agent-trust] granting Freehand workspace trust failed', error)
        return false
      } finally {
        await lock.release()
      }
    })
  } catch (error) {
    console.warn('[agent-trust] granting Freehand workspace trust failed', error)
    return false
  }
}

async function grantFreehandTrust(configPath: string, trustRoot: string): Promise<boolean> {
  let originalText: string | null = null
  let config: Record<string, unknown> = {}
  try {
    const raw = await readFile(configPath, 'utf-8')
    const { text } = splitByteOrderMark(raw)
    const errors: ParseError[] = []
    const parsed: unknown = parseJsonc(text, errors, { allowTrailingComma: true })
    if (errors.length > 0 || !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      console.warn(`[agent-trust] skipping unparseable Freehand config at ${configPath}`)
      return false
    }
    originalText = raw
    config = Object.fromEntries(Object.entries(parsed))
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
      console.warn(
        `[agent-trust] skipping unreadable Freehand config at ${configPath}${code ? ` (${code})` : ''}`
      )
      return false
    }
  }
  const existing = config.projects
  const projects =
    existing && typeof existing === 'object' && !Array.isArray(existing)
      ? Object.fromEntries(Object.entries(existing))
      : {}
  if (projects[trustRoot] === 'trusted') {
    return true
  }
  projects[trustRoot] = 'trusted'
  let serialized: string
  if (originalText === null) {
    serialized = `${JSON.stringify({ projects }, null, 2)}\n`
  } else {
    const edited = editJsoncPath(originalText, ['projects'], projects)
    serialized = edited.endsWith('\n') ? edited : `${edited}\n`
  }
  await mkdir(dirname(configPath), { recursive: true, mode: 0o700 })
  const staged = `${configPath}.${randomUUID()}`
  try {
    await writeFile(staged, serialized, { mode: 0o600 })
    await rename(staged, configPath)
    return true
  } catch (error) {
    await unlink(staged).catch(() => undefined)
    throw error
  }
}
