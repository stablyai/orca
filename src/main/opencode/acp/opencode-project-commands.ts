import { lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentSessionSlashCommand } from '../../../shared/agent-session/agent-session-wire'
import { RipgrepFilenameDecoder } from '../../../shared/file-listing/ripgrep-filename-decoder'
import { killSpawnedRipgrepProcess } from '../../../shared/ripgrep/ripgrep-process-availability'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import { spawnBundledRipgrep } from '../../ripgrep/bundled-ripgrep-spawn'
import { resolveBundledRipgrepWslRouting } from '../../ripgrep/bundled-ripgrep-wsl-routing'

const MAX_ENTRIES = 1_000
const MAX_FOLDERS = 32
const COMMAND_SEGMENT = /^[\p{L}\p{N}_-][\p{L}\p{M}\p{N}_.-]*$/u

async function directoryStamp(path: string): Promise<string | undefined> {
  const stat = await lstat(path, { bigint: true }).catch(() => null)
  return stat?.isDirectory() ? [stat.dev, stat.ino, stat.ctimeNs].join(':') : undefined
}

// Start at the chat folder. Explicit search roots can follow links even with --no-follow.
function candidates(cwd: string, signal: AbortSignal): Promise<string[]> {
  const child = spawnBundledRipgrep(
    [
      '--files',
      '--null',
      '--threads',
      '1',
      '--no-config',
      '--no-ignore',
      '--hidden',
      '--no-follow',
      '--max-depth',
      '10',
      '--path-separator',
      '/',
      '-g',
      '!/*',
      '-g',
      '/.opencode',
      '-g',
      '!/.opencode/*',
      '-g',
      '/.opencode/{command,commands}',
      '-g',
      '/.opencode/{command,commands}/**',
      '.'
    ],
    {
      cwd,
      ...resolveBundledRipgrepWslRouting(cwd, undefined),
      stdio: ['ignore', 'pipe', 'ignore']
    }
  )
  return new Promise((resolve) => {
    const paths: string[] = []
    let stopped = false
    const stop = () => {
      if (!stopped) {
        stopped = true
        killSpawnedRipgrepProcess(child)
      }
    }
    const decoder = new RipgrepFilenameDecoder(stop)
    child.once('error', () => {
      signal.removeEventListener('abort', stop)
      resolve([])
    })
    child.once('close', (code) => {
      signal.removeEventListener('abort', stop)
      resolve(!signal.aborted && (code === 0 || paths.length === MAX_ENTRIES) ? paths : [])
    })
    child.stdout?.on('data', (chunk: Buffer) => {
      if (stopped) {
        return
      }
      const names = decoder.decode(chunk)
      if (names) {
        for (const name of names.split('\0')) {
          if (name) {
            paths.push(name)
            if (paths.length === MAX_ENTRIES) {
              stop()
              break
            }
          }
        }
      }
    })
    signal.addEventListener('abort', stop, { once: true })
    if (signal.aborted) {
      stop()
    }
  })
}

// OpenCode 1.x can't delete a probe session. Only offer verified project filenames.
export async function openCodeProjectCommands(
  cwd: string,
  env: Readonly<Record<string, string>>,
  signal: AbortSignal
): Promise<AgentSessionSlashCommand[] | undefined> {
  signal.throwIfAborted()
  const disabled = readEnvironmentVariable(env, 'OPENCODE_DISABLE_PROJECT_CONFIG')
  if (disabled && /^(true|1)$/i.test(disabled.trim())) {
    return undefined
  }
  const root = await realpath(cwd).catch(() => undefined)
  if (!root) {
    return undefined
  }
  const stamps = new Map<string, string>()
  async function remember(path: string): Promise<boolean> {
    if (stamps.has(path)) {
      return true
    }
    const stamp = await directoryStamp(path)
    if (!stamp) {
      return false
    }
    stamps.set(path, stamp)
    return true
  }
  const config = join(root, '.opencode')
  if (!(await remember(root)) || !(await remember(config))) {
    return undefined
  }
  const primary = await remember(join(config, 'commands'))
  const legacy = await remember(join(config, 'command'))
  if (!primary && !legacy) {
    return undefined
  }
  signal.throwIfAborted()
  const folderLimit = stamps.size + MAX_FOLDERS - 2
  const names = new Set<string>()
  const scan = AbortSignal.any([signal, AbortSignal.timeout(3000)])
  const paths = await candidates(root, scan).catch(() => [])
  // Treat rg output as untrusted. Require each file under a stable chain of real directories.
  for (const path of paths) {
    signal.throwIfAborted()
    if (scan.aborted) {
      break
    }
    const match = /^(?:\.\/)?\.opencode\/(commands?)\/(.+)\.md$/u.exec(path)
    if (!match || match[2].length > 200) {
      continue
    }
    const [, dir, name] = match
    const parts = name.split('/')
    if (!parts.every((part) => COMMAND_SEGMENT.test(part))) {
      continue
    }
    let parent = join(config, dir)
    let valid = stamps.has(parent)
    for (const segment of parts.slice(0, -1)) {
      parent = join(parent, segment)
      if (!valid || (!stamps.has(parent) && stamps.size >= folderLimit)) {
        valid = false
        break
      }
      valid = await remember(parent)
    }
    if (valid && (await lstat(join(config, dir, `${name}.md`)).catch(() => null))?.isFile()) {
      names.add(name)
    }
  }
  for (const [path, stamp] of [...stamps].toReversed()) {
    signal.throwIfAborted()
    if (scan.aborted) {
      return undefined
    }
    if ((await directoryStamp(path)) !== stamp) {
      return undefined
    }
  }
  return names.size ? [...names].sort().map((name) => ({ name, kind: 'command' })) : undefined
}
