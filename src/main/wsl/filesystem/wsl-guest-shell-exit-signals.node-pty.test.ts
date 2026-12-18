// Only the `exit` command reports a WSL bridge pane shell's own exit. A terminate on a systemd
// distro hangs up (or TERMs) the shell, and WSL relays a status `exit 1` can give, so a signal, like
// Ctrl-D, must report nothing and end the shell, and its jobs, exactly as without the hook.
// Real shells on a real PTY.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as pty from 'node-pty'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { buildLocalShellReadyWrapperFiles } from '../../providers/local-pty/local-pty-shell-ready-wrapper-fileset'
import { getWslFishInitCommand } from '../../../shared/shell/wsl/wsl-login-shell-command'

// oxlint-disable-next-line no-control-regex -- OSC markers are delimited by ESC and BEL bytes
const EXIT_MARKER = /\x1b\]777;topo-shell-exit:(\d+)\x07/g
// Shell startup on a loaded CI host; each step below waits on output or exit, never on a clock.
const SHELL_TEST_TIMEOUT_MS = 20_000

const has = (shell: string): boolean =>
  process.platform !== 'win32' && spawnSync(shell, ['--version']).status === 0

let root = ''
let home = ''

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'topo-exit-signals-'))
  home = mkdtempSync(join(tmpdir(), 'topo-exit-signals-home-'))
  for (const [path, content] of buildLocalShellReadyWrapperFiles(root)) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
  }
})

// A test that times out mid-wait never reaches its own kill.
const livePtys = new Set<pty.IPty>()
afterEach(() => {
  for (const proc of livePtys) {
    proc.kill('SIGKILL')
  }
  livePtys.clear()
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
    env: { ZDOTDIR: join(root, 'zsh'), TOPO_SHELL_FEATURES: 'markers' }
  }),
  // bash as sh: the only sh the ENV file arms (dash has no $BASHPID to skip a subshell's exit).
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
  livePtys.add(proc)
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
    livePtys.delete(proc)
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
    /** Only fresh output can prove the shell survived the signal. */
    nextPromptAfter: (anchor: string, prompt: string): Promise<void> => {
      const start = output.length
      return until(() => {
        const at = output.indexOf(anchor, start)
        return (at !== -1 && output.includes(prompt, at + anchor.length)) || !!ended
      })
    },
    output: (): string => output,
    ended: async (): Promise<Ended> => {
      await until(() => !!ended)
      return ended!
    },
    isRunning: (): boolean => !ended
  }
}

// Set a recognizable prompt (avoiding the literal in the echoed line) so Ctrl-D is sent only once
// the shell's line editor has disabled ICANON; on Linux n_tty, VEOF sent during ICANON is lost.
// Its next appearance also shows the shell is idle again after a command.
const IDLE_PROMPT_AFTER_FAILURE: Record<string, string> = {
  bash: `PS1="\${PS1}"'PR''OMPT> '; false`,
  sh: `PS1="\${PS1}"'PR''OMPT> '; false`,
  zsh: `PS1="\${PS1}"'PR''OMPT> '; false`,
  fish: `function fish_prompt; printf 'PR%sMPT> ' O; end; false`
}

// What the shell itself would do on a signal: its traps (fish: its signal handlers).
const LIST_SIGNAL_HANDLERS: Record<string, string> = {
  bash: 'trap -p',
  sh: 'trap',
  zsh: 'trap; functions + | grep "^TRAP"',
  fish: 'functions --handlers-type signal'
}

/**
 * The last command failed (status 1); then the idle shell gets `signal`. Also lists the shell's
 * signal handlers first: the same handlers with and without the hook mean the same hangup of its
 * jobs and the same wait on a foreground child, without racing a job's death on a closing PTY.
 */
async function signalAfterFailure(shell: string, wsl: boolean, signal: NodeJS.Signals) {
  const pane = startShell(shell, wsl)
  // printf's format keeps the markers out of the echoed command line.
  pane.write(`printf 'HAN%sERS<' DL; ${LIST_SIGNAL_HANDLERS[shell]}; printf '>EN%s\\n' D`)
  await pane.printed('>END')
  const handlers = /HANDLERS<([\s\S]*?)>END/.exec(pane.output())![1]
  pane.write(IDLE_PROMPT_AFTER_FAILURE[shell])
  await pane.printed('PROMPT> ')
  const survivedOrEnded = pane.nextPromptAfter('AFTER', 'PROMPT> ')
  pane.signal(signal)
  pane.write("printf 'AF%sER\\n' T")
  // A shell can defer a fatal signal and still run this line, already queued, before dying of it
  // (bash under load). Only its next prompt means it survived the signal; killing it on AFTER
  // alone raced that deferred death.
  await survivedOrEnded
  if (pane.isRunning()) {
    pane.kill()
  }
  return { ...(await pane.ended()), handlers }
}

// A SIGSTOP that lands before the child has exec'd sleep can be lost (it keeps running), so each
// `jobs` poll stops it again, which is a no-op once it is stopped.
const STOP_THE_JOB: Record<string, string> = {
  bash: 'kill -STOP $!',
  sh: 'kill -STOP $!',
  zsh: 'kill -STOP $!',
  fish: 'kill -STOP $last_pid'
}
const STOPPED_JOB_STATE: Record<string, string> = {
  bash: 'Stopped',
  sh: 'Stopped',
  zsh: 'suspended',
  fish: 'stopped'
}

const SHELLS = Object.keys(LAUNCHES).filter((shell) => has(LAUNCHES[shell](true).file))

describe.each(SHELLS)('%s in a WSL bridge pane', (shell) => {
  it.each([
    ['exit 1', 1],
    ['false; exit', 1],
    ['exit 0', 0]
  ])(
    'reports `%s` with the status it exits with',
    async (command, status) => {
      const pane = startShell(shell, true)
      pane.write(command)
      expect(await pane.ended()).toMatchObject({ exitCode: status, markers: [String(status)] })
    },
    // Starts real shells on a PTY, which is slow on a loaded host.
    SHELL_TEST_TIMEOUT_MS
  )

  it(
    'reports nothing for Ctrl-D',
    async () => {
      const pane = startShell(shell, true)
      pane.write(IDLE_PROMPT_AFTER_FAILURE[shell])
      await pane.printed('PROMPT> ')
      pane.type('\x04')
      expect((await pane.ended()).markers).toEqual([])
    },
    // Starts real shells on a PTY, which is slow on a loaded host.
    SHELL_TEST_TIMEOUT_MS
  )

  // A marker from an exit the shell refused would let a later terminate with that code skip the wait.
  it(
    'refuses `exit 1 2` as without the hook, and reports nothing',
    async () => {
      const pane = startShell(shell, true)
      pane.write('exit 1 2')
      pane.write("printf 'AF%sER\\n' T")
      await pane.printed('AFTER')
      expect(pane.isRunning()).toBe(true)
      pane.kill()
      expect((await pane.ended()).markers).toEqual([])
    },
    // Starts real shells on a PTY, which is slow on a loaded host.
    SHELL_TEST_TIMEOUT_MS
  )

  // The shell warns and stays open; a second builtin call would close it.
  it(
    'refuses `exit 7` with a stopped job as without the hook, and reports nothing',
    async () => {
      const pane = startShell(shell, true)
      pane.write('sleep 60 &')
      for (
        let attempt = 0;
        pane.isRunning() &&
        !(pane.output().split('JOBS<').pop() ?? '').includes(STOPPED_JOB_STATE[shell]);
        attempt++
      ) {
        pane.write(
          `${STOP_THE_JOB[shell]}; printf 'JO%sS<' B; jobs; printf '>DO%s${attempt}\\n' NE`
        )
        await pane.printed(`>DONE${attempt}`)
      }
      // zsh exits without the warning when the previous command was `jobs`.
      pane.write('true')
      pane.write('exit 7')
      pane.write("printf 'AF%sER\\n' T")
      await pane.printed('AFTER')
      expect(pane.isRunning()).toBe(true)
      pane.kill()
      expect((await pane.ended()).markers).toEqual([])
    },
    // Starts real shells on a PTY, which is slow on a loaded host.
    SHELL_TEST_TIMEOUT_MS
  )

  it.each(['SIGHUP', 'SIGTERM'] as const)(
    'reports nothing for %s, and ends as without the hook, with the same signal handlers',
    async (signal) => {
      const withHook = await signalAfterFailure(shell, true, signal)
      const without = await signalAfterFailure(shell, false, signal)
      expect(withHook.markers).toEqual([])
      expect({
        exitCode: withHook.exitCode,
        signal: withHook.signal,
        handlers: withHook.handlers
      }).toEqual({ exitCode: without.exitCode, signal: without.signal, handlers: without.handlers })
    },
    // Starts real shells on a PTY, which is slow on a loaded host.
    SHELL_TEST_TIMEOUT_MS
  )
})

// A user's own `exit` stays theirs; the pane then reports nothing and keeps the full stop wait.
describe.each(SHELLS.filter((shell) => shell !== 'sh'))('%s with a user exit function', (shell) => {
  const USER_CONFIG: Record<string, [string, string]> = {
    bash: ['.bash_profile', 'exit() { echo USER-EXIT; builtin exit "$@"; }\n'],
    zsh: ['.zshrc', 'exit() { print USER-EXIT; builtin exit "$@" }\n'],
    fish: [
      '.config/fish/config.fish',
      'function exit\n    echo USER-EXIT\n    builtin exit $argv\nend\n'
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
        pane.write('exit 2')
        const ended = await pane.ended()
        expect(ended.output).toContain('USER-EXIT')
        expect(ended).toMatchObject({ exitCode: 2, markers: [] })
      } finally {
        rmSync(join(home, file), { force: true })
      }
    },
    // Starts real shells on a PTY, which is slow on a loaded host.
    SHELL_TEST_TIMEOUT_MS
  )
})

// bash expands an alias in a `name() {` header while parsing, which broke the rest of the rcfile.
it.runIf(SHELLS.includes('bash'))(
  "bash keeps a user's exit alias and still runs the rest of its startup",
  async () => {
    writeFileSync(join(home, '.bash_profile'), "alias exit='builtin exit'\n")
    try {
      const pane = startShell('bash', true)
      pane.write('exit 2')
      const ended = await pane.ended()
      expect(ended.output).not.toContain('syntax error')
      expect(ended).toMatchObject({ exitCode: 2, markers: [] })
    } finally {
      rmSync(join(home, '.bash_profile'), { force: true })
    }
  },
  // Starts a real shell on a PTY, which is slow on a loaded host.
  SHELL_TEST_TIMEOUT_MS
)
