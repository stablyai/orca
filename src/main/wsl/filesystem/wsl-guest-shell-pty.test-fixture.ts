// A WSL bridge pane's guest shells on a real PTY, for the exit-marker tests: each launch with the
// pane's startup files, and the same shell with the wrapper inert (no WSL_DISTRO_NAME).
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as pty from 'node-pty'
import { afterAll, beforeAll } from 'vitest'
import { buildLocalShellReadyWrapperFiles } from '../../providers/local-pty/local-pty-shell-ready-wrapper-fileset'
import { getWslFishInitCommand } from '../../../shared/shell/wsl/wsl-login-shell-command'

// oxlint-disable-next-line no-control-regex -- OSC markers are delimited by ESC and BEL bytes
export const EXIT_MARKER = /\x1b\]777;orca-shell-exit:(\d+)\x07/g
// Shell startup on a loaded CI host; each step below waits on output or exit, never on a clock.
export const SHELL_TEST_TIMEOUT_MS = 20_000

export const has = (shell: string): boolean =>
  process.platform !== 'win32' && spawnSync(shell, ['--version']).status === 0

export const dirs = { root: '', home: '' }

/** Writes the pane's startup files and a scratch home for the calling test file. */
export function setUpGuestShellDirs(): void {
  beforeAll(() => {
    dirs.root = mkdtempSync(join(tmpdir(), 'orca-exit-shells-'))
    dirs.home = mkdtempSync(join(tmpdir(), 'orca-exit-shells-home-'))
    for (const [path, content] of buildLocalShellReadyWrapperFiles(dirs.root)) {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, content)
    }
  })
  afterAll(() => {
    rmSync(dirs.root, { recursive: true, force: true })
    rmSync(dirs.home, { recursive: true, force: true })
  })
}

/** Writes a user startup file under the scratch home; returns its removal. */
export function writeUserFile(file: string, content: string): () => void {
  const path = join(dirs.home, file)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
  return () => rmSync(path, { force: true })
}

type Launch = { file: string; args: string[]; env?: Record<string, string> }

/** How a WSL bridge pane starts each shell; `wsl: false` is the same shell with the hooks inert. */
export const LAUNCHES: Record<string, (wsl: boolean) => Launch> = {
  bash: () => ({
    file: 'bash',
    args: ['--noprofile', '--rcfile', join(dirs.root, 'bash', 'rcfile'), '-i']
  }),
  zsh: () => ({
    file: 'zsh',
    args: ['-i'],
    env: { ZDOTDIR: join(dirs.root, 'zsh'), ORCA_SHELL_FEATURES: 'markers' }
  }),
  // bash as sh: the only sh the ENV file arms (dash has no $BASHPID to skip a subshell's exit).
  sh: () => ({ file: 'bash', args: ['--posix', '-i'], env: { ENV: join(dirs.root, 'sh', 'env') } }),
  fish: (wsl) => ({ file: 'fish', args: wsl ? ['-C', getWslFishInitCommand(), '-i'] : ['-i'] })
}

// Each shell's line editor turns on bracketed paste once it holds the terminal in raw mode.
const LINE_EDITOR_READY = '\x1b[?2004h'

export type Ended = {
  exitCode: number
  signal: number | undefined
  markers: string[]
  output: string
}

export function startShell(shell: string, wsl: boolean, extraEnv: Record<string, string> = {}) {
  const launch = LAUNCHES[shell](wsl)
  const proc = pty.spawn(launch.file, launch.args, {
    name: 'xterm',
    cols: 120,
    rows: 30,
    cwd: dirs.home,
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: dirs.home,
      XDG_CONFIG_HOME: join(dirs.home, '.config'),
      TERM: 'xterm',
      ...launch.env,
      ...extraEnv,
      ...(wsl ? { WSL_DISTRO_NAME: 'Ubuntu' } : {})
    }
  })
  let output = ''
  let ended: Ended | undefined
  const waiters = new Set<() => void>()
  const wake = (): void => waiters.forEach((waiter) => waiter())
  proc.onData((data) => {
    output += data
    // fish waits for the terminal to answer its device-attributes query.
    if (data.includes('\x1b[0c') || data.includes('\x1b[c')) {
      proc.write('\x1b[?62;22c')
    }
    wake()
  })
  proc.onExit(({ exitCode, signal }) => {
    ended = {
      exitCode,
      signal: signal || undefined,
      markers: [...output.matchAll(EXIT_MARKER)].map((match) => match[1]),
      output
    }
    wake()
  })
  const until = (done: () => boolean): Promise<void> =>
    new Promise((resolve) => {
      const check = (): void => {
        if (done()) {
          waiters.delete(check)
          resolve()
        }
      }
      waiters.add(check)
      check()
    })
  return {
    write: (line: string): void => proc.write(`${line}\r`),
    type: (data: string): void => proc.write(data),
    signal: (name: NodeJS.Signals): void => {
      process.kill(proc.pid, name)
    },
    kill: (): void => proc.kill('SIGKILL'),
    printed: (text: string): Promise<void> => until(() => output.includes(text) || !!ended),
    /** Until `pattern` matched `count` times in the output, or the shell ended. */
    matched: (pattern: RegExp, count = 1): Promise<void> =>
      until(() => (output.match(new RegExp(pattern, 'g')) ?? []).length >= count || !!ended),
    output: (): string => output,
    /**
     * Runs `command`, then waits until the shell's line editor holds the terminal again. A Linux
     * PTY drops an EOF typed while the shell still has the terminal in cooked mode.
     */
    awaitPromptAfter: async (command: string): Promise<void> => {
      // printf's format keeps the markers out of the echoed command line.
      proc.write(`printf 'RE%sDY\\n' A; ${command}\r`)
      await until(() => output.includes('READY') || !!ended)
      const readyAt = output.lastIndexOf('READY')
      await until(() => output.slice(readyAt).includes(LINE_EDITOR_READY) || !!ended)
    },
    ended: async (): Promise<Ended> => {
      await until(() => !!ended)
      return ended!
    },
    isRunning: (): boolean => !ended
  }
}

export const SHELLS = Object.keys(LAUNCHES).filter((shell) => has(LAUNCHES[shell](true).file))
