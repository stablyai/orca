import { createHash } from 'node:crypto'
import { copyFile, lstat, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import {
  resolveCliCommandAsync,
  withCliCommandLookupPass
} from '../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { quotePosixShell } from '../../shared/shell/launch/shell-argument-quoting'
import { isSafeOwnedDirectory } from '../../shared/secure-storage/owned-private-directory'
import { heavyCommandPaths, ensureHeavyCommandDirectory } from './heavy-command-paths'
import { prepareHeavyCommandHost } from './heavy-command-host'
import { isSqliteAvailable } from '../sqlite/sync-database'

const COMMANDS = [
  'node',
  'python',
  'python3',
  'pytest',
  'pyright',
  'basedpyright',
  'pnpm',
  'npm',
  'npx',
  'yarn',
  'bun',
  'corepack',
  'vitest',
  'jest',
  'tsc',
  'eslint',
  'oxlint',
  'biome',
  'cargo',
  'rustc',
  'java',
  'gradle',
  'xcodebuild',
  'swift',
  'dotnet',
  'make',
  'ninja',
  'cmake',
  'msbuild',
  'pip',
  'pip3',
  'uv',
  'emulator'
]

export function posixHeavyCommandShim(command: string, cli: string, fallback: string): string {
  const direct = 'exec "$program" "$@"'
  let fast = ''
  if (command === 'node') {
    fast = `heavy=\nfor arg do\n  case "$arg" in *pyright*|*vitest*|*jest*|*/tsc|*/tsc.js|*pnpm.cjs|*npm-cli.js|*npx-cli.js|*eslint*|*oxlint*|*webpack*|*rollup*|*next*) heavy=1; break ;; esac\ndone\n[ -n "$heavy" ] || ${direct}\n`
  } else if (command === 'python' || command === 'python3') {
    fast = `case "$*" in *pyright*|*pytest*|*unittest*|*pip*) ;; *) ${direct} ;; esac\n`
  }
  return `#!/bin/sh
search_path=
remaining=\${PATH-}
while :; do
  entry=\${remaining%%:*}
  case "$entry" in
    *heavy-command-shims*) ;;
    *) search_path="\${search_path:+$search_path:}\${entry:-.}" ;;
  esac
  case "$remaining" in *:*) remaining=\${remaining#*:} ;; *) break ;; esac
done
program=$(PATH="$search_path" command -v ${quotePosixShell(command)}) || program=${quotePosixShell(fallback)}
if [ ! -f "$program" ] || [ ! -x "$program" ]; then
  printf '%s\\n' ${quotePosixShell(`Orca: ${command} is not available in the current PATH`)} >&2
  exit 127
fi
${fast}export ORCA_NODE_OPTIONS="\${NODE_OPTIONS-}"
export ORCA_NODE_REPL_EXTERNAL_MODULE="\${NODE_REPL_EXTERNAL_MODULE-}"
exec ${quotePosixShell(cli)} work wrap -- "$program" "$@"
`
}

const preparations = new Map<string, Promise<string>>()

async function shimDirectory(cli: string, path: string): Promise<string> {
  const resolved = await withCliCommandLookupPass(async () => {
    const entries: [string, string][] = []
    for (const command of COMMANDS) {
      const program = await resolveCliCommandAsync(command, {
        pathEnv: path,
        installDirAllowed: (dir) => !dir.includes('heavy-command-shims')
      })
      if (isAbsolute(program) && !program.includes('heavy-command-shims')) {
        entries.push([command, program])
      }
    }
    return entries
  })
  if (process.platform === 'win32' && !cli.toLowerCase().endsWith('.exe')) {
    throw new Error('Heavy commands need the native Orca CLI launcher on Windows')
  }
  const launcher = await lstat(cli)
  const identity = createHash('sha256')
    .update(JSON.stringify([5, cli, launcher.size, launcher.mtimeMs, resolved]))
    .digest('hex')
    .slice(0, 24)
  const parent = join(heavyCommandPaths().directory, 'heavy-command-shims')
  await ensureHeavyCommandDirectory(parent)
  const directory = join(parent, identity)
  try {
    if (isSafeOwnedDirectory(await lstat(directory))) {
      return directory
    }
    throw new Error('The command shim directory is not private')
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') {
      throw error
    }
  }
  const temporary = `${directory}.${process.pid}.${Date.now()}`
  await mkdir(temporary, { mode: 0o700 })
  try {
    for (const [command, program] of resolved) {
      if (process.platform === 'win32') {
        if (/[\r\n]/.test(cli + program)) {
          throw new Error('A command path contains a newline')
        }
        await copyFile(cli, join(temporary, `${command}.exe`), constants.COPYFILE_EXCL)
        await writeFile(
          join(temporary, `${command}.heavy.cfg`),
          `cli=${cli}\nreal=${program}\ncommand=${command}\n`,
          {
            mode: 0o600,
            flag: 'wx'
          }
        )
      } else {
        await writeFile(join(temporary, command), posixHeavyCommandShim(command, cli, program), {
          mode: 0o700,
          flag: 'wx'
        })
      }
    }
    try {
      await rename(temporary, directory)
    } catch (error) {
      const existing = await lstat(directory).catch(() => null)
      if (!existing || !isSafeOwnedDirectory(existing)) {
        throw error
      }
    }
    return directory
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}

export async function applyHeavyCommandEnvironment(env: Record<string, string>): Promise<void> {
  if (!isSqliteAvailable()) {
    return
  }
  const cli = env.ORCA_CLI_COMMAND
  if (!cli || !isAbsolute(cli)) {
    return
  }
  if (process.platform === 'win32' && !cli.toLowerCase().endsWith('.exe')) {
    return
  }
  try {
    await lstat(cli)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return
    }
    throw error
  }
  void prepareHeavyCommandHost().catch((error: unknown) =>
    console.warn('[heavy-commands] Host preparation:', error)
  )
  const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH'
  const previous = env.ORCA_HEAVY_COMMAND_BIN
  const path = (env[key] ?? process.env.PATH ?? '')
    .split(delimiter)
    .filter((entry) => entry && entry !== previous && !entry.includes('heavy-command-shims'))
    .join(delimiter)
  const cacheKey = `${cli}\n${path}`
  let preparation = preparations.get(cacheKey)
  if (!preparation) {
    preparation = shimDirectory(cli, path)
    preparations.set(cacheKey, preparation)
    void preparation.catch(() => {
      preparations.delete(cacheKey)
    })
  }
  const directory = await preparation
  env.ORCA_HEAVY_COMMAND_BIN = directory
  env[key] = [directory, path].filter(Boolean).join(delimiter)
  delete env.ORCA_HEAVY_COMMAND_ID
  delete env.ORCA_HEAVY_COMMAND_TOKEN
}
