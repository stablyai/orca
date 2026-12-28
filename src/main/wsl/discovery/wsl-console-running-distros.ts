// Where wsl.exe drops redirected list output (#35509) it still writes to a console, so ask through one.
import { createRequire } from 'node:module'
import type * as pty from 'node-pty'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { stripAnsiEscapeSequences } from '#shared/terminal/protocol/escape/ansi-escape-sequences'
import { spawnWithSystemConptyFallback } from '../../windows/bundled-conpty-fallback'
import { resolveWslInteropSpawnCwdAsync } from '../execution/wsl-interop-spawn-directory'

declare const __ORCA_BUN_AOT__: boolean | undefined
const MAX_OUTPUT_CHARS = 64 * 1024
// ConPTY may place rows by cursor moves rather than line feeds.
// oxlint-disable-next-line no-control-regex -- matches the ESC that introduces a cursor move.
const CURSOR_POSITION = /\u001b\[\d*(?:;\d*)?[Hf]/g

export type WslConsole = Pick<pty.IPty, 'onData' | 'onExit' | 'kill'>
export type SpawnWslConsole = (args: string[]) => WslConsole | Promise<WslConsole>

type WslConsolePtyBackend = (
  file: string,
  args: string[],
  options: { name: string; cols: number; rows: number; cwd?: string; env: NodeJS.ProcessEnv }
) => WslConsole | Promise<WslConsole>

let registeredPtyBackend: WslConsolePtyBackend | null = null

/** Registered by `pty-backend.ts` so `wsl-console-running-distros` stays outside the main PTY graph. */
export function registerWslConsolePtyBackend(backend: WslConsolePtyBackend): void {
  registeredPtyBackend = backend
}

const spawnWslConsole: SpawnWslConsole = async (args) => {
  const options = {
    name: 'xterm',
    cols: 512,
    rows: 50,
    cwd: await resolveWslInteropSpawnCwdAsync(),
    env: process.env
  }
  if (registeredPtyBackend) {
    return registeredPtyBackend(windowsSystem32Binary('wsl.exe'), args, options)
  }
  if (typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__) {
    throw new Error('WSL console fallback requires a registered PTY backend in Bun AOT runtime')
  }
  const requireFromMain = createRequire(__filename)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: node-pty's installed package implements the declared spawn contract.
  const nodePty = requireFromMain('node-pty') as typeof pty
  const binary = windowsSystem32Binary('wsl.exe')
  return spawnWithSystemConptyFallback(
    (useConptyDll) => nodePty.spawn(binary, args, { ...options, useConptyDll }),
    binary
  )
}

// Non-quiet output: a localized header, then one name per row; the default carries a localized suffix.
// Some locales omit the space (ko-KR), use a no-break space (nb-NO), or full-width parens.
// Imported names can hold spaces or parens (`wsl --import "Ubuntu 22.04"`), so match the registered names.
const DEFAULT_SUFFIX = /^\s*[(\uff08].*[)\uff09]$/

function consoleText(output: string): string {
  return stripAnsiEscapeSequences(output.replace(CURSOR_POSITION, '\n'))
}

/** Registered names among the console's rows; anything else the console painted is ignored. */
export function parseConsoleWslDistros(output: string, registered: readonly string[]): string[] {
  // Longest first: "Ubuntu (WSL2) (Default)" belongs to "Ubuntu (WSL2)", not to "Ubuntu".
  const candidates = registered
    .filter((distro) => distro.length > 0)
    .map((distro) => ({ distro, key: distro.toLowerCase() }))
    .sort((a, b) => b.key.length - a.key.length)
  const found = new Set<string>()
  for (const line of consoleText(output).split(/\r?\n|\r/)) {
    const key = line
      .trim()
      .replace(/^\*\s*/, '')
      .toLowerCase()
    const match =
      candidates.find((candidate) => candidate.key === key) ??
      candidates.find(
        (candidate) =>
          key.startsWith(candidate.key) && DEFAULT_SUFFIX.test(key.slice(candidate.key.length))
      )
    if (match) {
      found.add(match.distro)
    }
  }
  return [...found]
}

/**
 * Only a painted registered name counts. A blank console may itself have lost the output, and the
 * "none running" text is localized, so on these hosts "nothing runs" stays unverifiable (#35509).
 */
export function consoleRunningVerdict(
  output: string,
  exitCode: number,
  registered: readonly string[]
): string[] | Error {
  const running = parseConsoleWslDistros(output, registered)
  if (exitCode === 0 && running.length > 0) {
    return running
  }
  return new Error(`wsl.exe console list was not recognisable (exit ${exitCode})`)
}

/** Running distros among `registered`. A list call never starts a distro; throws when the console can't answer. */
export async function listRunningWslDistrosViaConsole(
  registered: readonly string[],
  timeoutMs: number,
  spawn: SpawnWslConsole = spawnWslConsole
): Promise<string[]> {
  const proc = await spawn(['--list', '--running'])
  return new Promise((resolve, reject) => {
    let output = ''
    let settled = false
    const subscriptions: pty.IDisposable[] = []
    const finish = (verdict: string[] | Error): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      subscriptions.forEach((subscription) => subscription.dispose())
      if (verdict instanceof Error) {
        try {
          proc.kill()
        } catch {
          // Already exited.
        }
        reject(verdict)
        return
      }
      resolve(verdict)
    }
    const timer = setTimeout(() => finish(new Error('wsl.exe console list timed out')), timeoutMs)
    subscriptions.push(
      proc.onData((data) => {
        output += data
        if (output.length > MAX_OUTPUT_CHARS) {
          finish(new Error('wsl.exe console list output exceeded its limit'))
        }
      }),
      // node-pty / Rust PTY host reports exit only after the console's output has drained.
      proc.onExit(({ exitCode }) => finish(consoleRunningVerdict(output, exitCode, registered)))
    )
  })
}
