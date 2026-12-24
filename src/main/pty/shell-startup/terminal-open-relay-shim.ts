import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { TERMINAL_OPEN_RELAY_COMMAND } from '../../../shared/terminal/open-relay/terminal-open-document'

const RELAY_DIR_NAME = 'terminal-open-relay'
export const TERMINAL_OPEN_RELAY_DIR_ENV = 'ORCA_OPEN_RELAY_DIR'
export const TERMINAL_OPEN_RELAY_CLI_ENV = 'ORCA_OPEN_RELAY_CLI'
export const TERMINAL_OPEN_RELAY_DISABLE_ENV = 'ORCA_DISABLE_OPEN_RELAY'

type PairedClientReader = { hasPairedRemoteClients?: (scope?: 'mobile') => Promise<boolean> }

type RelayTool = 'open' | 'xdg-open'

function relayToolFor(platform: NodeJS.Platform): RelayTool | null {
  if (platform === 'darwin') {
    return 'open'
  }
  return platform === 'linux' ? 'xdg-open' : null
}

// The real command always runs exactly as typed; the relay is a detached side call that never blocks or prints.
// The real command is the next one on PATH after this shim, so a user's own wrapper still runs.
function relayScript(tool: RelayTool): string {
  const realLookup = [
    'real=',
    'orca_relay_self=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)',
    'orca_relay_ifs=$IFS',
    'IFS=:',
    'set -f',
    'for orca_relay_dir in ${PATH:-}; do',
    '  [ -n "$orca_relay_dir" ] || continue',
    '  orca_relay_real_dir=$(CDPATH= cd -- "$orca_relay_dir" 2>/dev/null && pwd -P) || continue',
    '  [ "$orca_relay_real_dir" = "$orca_relay_self" ] && continue',
    // Another Orca profile's shim would look for the next one too, and two of them would run each other forever.
    `  case "$orca_relay_real_dir" in */${RELAY_DIR_NAME}) continue ;; esac`,
    `  if [ -x "$orca_relay_dir/${tool}" ]; then real="$orca_relay_dir/${tool}"; break; fi`,
    'done',
    'set +f',
    'IFS=$orca_relay_ifs',
    `[ -n "$real" ] || { echo "${tool}: command not found" >&2; exit 127; }`
  ].join('\n')
  return [
    '#!/bin/sh',
    '# Orca: tells a paired phone which local files this command shows, then runs the real command.',
    realLookup,
    'if [ -n "${ORCA_PANE_KEY:-}" ] && [ -n "${ORCA_OPEN_RELAY_CLI:-}" ] && [ -x "$ORCA_OPEN_RELAY_CLI" ]; then',
    `  ("$ORCA_OPEN_RELAY_CLI" ${TERMINAL_OPEN_RELAY_COMMAND} ${tool} "$@" </dev/null >/dev/null 2>&1 &)`,
    'fi',
    'exec "$real" "$@"',
    ''
  ].join('\n')
}

const prepared = new Map<string, Promise<string | null>>()

/** Writes the `open`/`xdg-open` relay shim under userData once per launch; null where the platform has no such command. */
export function prepareTerminalOpenRelayShimDir(
  userDataPath: string,
  platform: NodeJS.Platform = process.platform
): Promise<string | null> {
  const tool = relayToolFor(platform)
  if (!tool) {
    return Promise.resolve(null)
  }
  const dir = join(userDataPath, RELAY_DIR_NAME)
  const existing = prepared.get(dir)
  if (existing) {
    return existing
  }
  const pending = writeRelayShim(dir, tool).then((ready) => {
    if (!ready) {
      // Retry on the next terminal; a failure here may be a transient disk error.
      prepared.delete(dir)
    }
    return ready ? dir : null
  })
  prepared.set(dir, pending)
  return pending
}

/** The relay folder for a new terminal, prepared only while a phone is paired: a paired desktop alone never sees the
 *  preview, so it gets no shim and no relay process. */
export async function terminalOpenRelayDirFor(
  runtime: PairedClientReader | null | undefined,
  userDataPath: string
): Promise<string | null> {
  return (await runtime?.hasPairedRemoteClients?.('mobile')) === true
    ? prepareTerminalOpenRelayShimDir(userDataPath)
    : null
}

/** What a new terminal's env needs to know about paired clients. */
export async function pairedClientSpawnOptions(
  runtime: PairedClientReader | null | undefined,
  userDataPath: string
): Promise<{ hasPairedRemoteClients: boolean; terminalOpenRelayDir: string | null }> {
  const [hasPairedRemoteClients, terminalOpenRelayDir] = await Promise.all([
    runtime?.hasPairedRemoteClients?.() ?? false,
    terminalOpenRelayDirFor(runtime, userDataPath)
  ])
  return { hasPairedRemoteClients, terminalOpenRelayDir }
}

async function writeRelayShim(dir: string, tool: RelayTool): Promise<boolean> {
  const target = join(dir, tool)
  const script = relayScript(tool)
  try {
    const current = await readFile(target, 'utf8').catch(() => null)
    if (current !== script) {
      await mkdir(dir, { recursive: true })
      // Rename into place so a terminal starting meanwhile never runs a half-written script.
      const temp = `${target}.${randomUUID()}.tmp`
      try {
        await writeFile(temp, script, { mode: 0o755 })
        await rename(temp, target)
      } finally {
        await rm(temp, { force: true })
      }
    }
    await chmod(target, 0o755)
    return true
  } catch (error) {
    // A missing relay only loses the phone preview; the terminal keeps the real command.
    console.warn(
      '[terminal-open-relay] shim unavailable:',
      error instanceof Error ? error.message : String(error)
    )
    return false
  }
}

/** Puts the relay first on PATH for local POSIX terminals while a phone is paired. */
export function applyTerminalOpenRelayEnv(
  env: Record<string, string>,
  options: {
    isWsl?: boolean
    /** From terminalOpenRelayDirFor: null unless a phone is paired and the shim was written. */
    terminalOpenRelayDir?: string | null
    inheritedEnv?: NodeJS.ProcessEnv
  },
  cliLauncher: string | null
): void {
  delete env[TERMINAL_OPEN_RELAY_DIR_ENV]
  delete env[TERMINAL_OPEN_RELAY_CLI_ENV]
  // An Orca started from another Orca's terminal inherits that one's shim on PATH.
  const path = env.PATH?.split(':') ?? []
  const rest = path.filter((entry) => basename(entry) !== RELAY_DIR_NAME)
  if (rest.length !== path.length) {
    env.PATH = rest.join(':')
  }
  const inherited = options.inheritedEnv ?? process.env
  const disabled =
    env[TERMINAL_OPEN_RELAY_DISABLE_ENV] === '1' ||
    inherited[TERMINAL_OPEN_RELAY_DISABLE_ENV] === '1'
  if (disabled || options.isWsl === true || !cliLauncher || !options.terminalOpenRelayDir) {
    return
  }
  const dir = options.terminalOpenRelayDir
  env.PATH = [dir, ...rest.filter((entry) => entry.length > 0)].join(':')
  env[TERMINAL_OPEN_RELAY_DIR_ENV] = dir
  env[TERMINAL_OPEN_RELAY_CLI_ENV] = cliLauncher
}
