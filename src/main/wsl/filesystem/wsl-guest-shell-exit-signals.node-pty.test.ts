// A terminate on a systemd distro hangs up (or TERMs) the pane's shell, and WSL relays its status:
// zsh gives 1, the same as `exit 1`. The exit hooks must stay silent then, and the shell must die
// exactly as it would without them. Real shells on a real PTY.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as pty from 'node-pty'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildLocalShellReadyWrapperFiles } from '../../providers/local-pty/local-pty-shell-ready-wrapper-fileset'
import { getWslFishInitCommand } from '../../../shared/shell/wsl/wsl-login-shell-command'

// oxlint-disable-next-line no-control-regex -- OSC markers are delimited by ESC and BEL bytes
const EXIT_MARKER = /\x1b\]777;orca-shell-exit:(\d+)\x07/g
// Shell startup on a loaded CI host; each step below waits on output or exit, never on a clock.
const SHELL_TEST_TIMEOUT_MS = 20_000

const has = (shell: string): boolean =>
  process.platform !== 'win32' && spawnSync(shell, ['--version']).status === 0

let root = ''
let home = ''

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-exit-signals-'))
  home = mkdtempSync(join(tmpdir(), 'orca-exit-signals-home-'))
  for (const [path, content] of buildLocalShellReadyWrapperFiles(root)) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
  }
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
})

type Launch = { file: string; args: string[]; env?: Record<string, string> }

/** How a WSL bridge pane starts each shell; `wsl: false` is the same shell with the hooks inert. */
const LAUNCHES: Record<string, (wsl: boolean) => Launch> = {
  bash: () => ({
    file: 'bash',
    args: ['--noprofile', '--rcfile', join(root, 'bash', 'rcfile'), '-i']
  }),
  zsh: () => ({
    file: 'zsh',
    args: ['-i'],
    env: { ZDOTDIR: join(root, 'zsh'), ORCA_SHELL_FEATURES: 'markers' }
  }),
  // bash as sh: the only sh the ENV hook arms (dash cannot list traps in $(...)).
  sh: () => ({ file: 'bash', args: ['--posix', '-i'], env: { ENV: join(root, 'sh', 'env') } }),
  fish: (wsl) => ({ file: 'fish', args: wsl ? ['-C', getWslFishInitCommand(), '-i'] : ['-i'] })
}

type Ended = { exitCode: number; signal: number | undefined; markers: string[]; output: string }

function startShell(shell: string, wsl: boolean) {
  const launch = LAUNCHES[shell](wsl)
  const proc = pty.spawn(launch.file, launch.args, {
    name: 'xterm',
    cols: 120,
    rows: 30,
    cwd: home,
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      TERM: 'xterm',
      ...launch.env,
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
    signal: (name: NodeJS.Signals): void => {
      process.kill(proc.pid, name)
    },
    kill: (): void => proc.kill('SIGKILL'),
    printed: (text: string): Promise<void> => until(() => output.includes(text) || !!ended),
    ended: async (): Promise<Ended> => {
      await until(() => !!ended)
      return ended!
    },
    isRunning: (): boolean => !ended
  }
}

/** The last command failed (status 1), then the idle shell at its prompt gets `signal`. */
async function signalAfterFailure(shell: string, wsl: boolean, signal: NodeJS.Signals) {
  const pane = startShell(shell, wsl)
  // printf's format keeps READY out of the echoed command line.
  pane.write("printf 'RE%sDY\\n' A; false")
  await pane.printed('READY')
  pane.signal(signal)
  // A shell that ignores the signal answers this; one that dies of it never does.
  pane.write("printf 'AF%sER\\n' T")
  await pane.printed('AFTER')
  if (pane.isRunning()) {
    pane.kill()
  }
  return pane.ended()
}

const SHELLS = Object.keys(LAUNCHES).filter((shell) => has(LAUNCHES[shell](true).file))

describe.each(SHELLS)('%s in a WSL bridge pane', (shell) => {
  it(
    'reports a voluntary exit 1',
    async () => {
      const pane = startShell(shell, true)
      pane.write('exit 1')
      expect(await pane.ended()).toMatchObject({ exitCode: 1, markers: ['1'] })
    },
    // Starts real shells on a PTY, which is slow on a loaded host.
    SHELL_TEST_TIMEOUT_MS
  )

  it.each(['SIGHUP', 'SIGTERM'] as const)(
    'reports nothing for %s after a failed command, and ends as it would without the hooks',
    async (signal) => {
      const withHooks = await signalAfterFailure(shell, true, signal)
      const without = await signalAfterFailure(shell, false, signal)
      expect(withHooks.markers).toEqual([])
      expect({ exitCode: withHooks.exitCode, signal: withHooks.signal }).toEqual({
        exitCode: without.exitCode,
        signal: without.signal
      })
    },
    // Starts real shells on a PTY, which is slow on a loaded host.
    SHELL_TEST_TIMEOUT_MS
  )
})

// A user's own HUP handler stays theirs; the pane then reports nothing and keeps the full wait.
describe.each(SHELLS.filter((shell) => shell !== 'sh'))('%s with a user HUP trap', (shell) => {
  const USER_CONFIG: Record<string, [string, string]> = {
    bash: ['.bash_profile', "trap 'echo USER-HUP' HUP\n"],
    zsh: ['.zshrc', "trap 'print USER-HUP' HUP\n"],
    fish: [
      '.config/fish/config.fish',
      'function __user_hup --on-signal HUP\n    echo USER-HUP\nend\n'
    ]
  }

  it(
    'keeps it and reports no exit of its own',
    async () => {
      const [file, content] = USER_CONFIG[shell]
      mkdirSync(dirname(join(home, file)), { recursive: true })
      writeFileSync(join(home, file), content)
      try {
        const pane = startShell(shell, true)
        pane.write("printf 'RE%sDY\\n' A")
        await pane.printed('READY')
        pane.signal('SIGHUP')
        await pane.printed('USER-HUP')
        pane.write('exit 1')
        const ended = await pane.ended()
        expect(ended.output).toContain('USER-HUP')
        expect(ended.markers).toEqual([])
      } finally {
        rmSync(join(home, file), { force: true })
      }
    },
    // Starts real shells on a PTY, which is slow on a loaded host.
    SHELL_TEST_TIMEOUT_MS
  )
})
