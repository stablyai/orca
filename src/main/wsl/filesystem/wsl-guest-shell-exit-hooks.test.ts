// A WSL bridge pane's guest shell reports its own exit, with its status; real shells run the hooks.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildWslInteractiveLoginShellCommand } from '#shared/shell/wsl/wsl-login-shell-command'
import { buildLocalShellReadyWrapperFiles } from '../../providers/local-pty/local-pty-shell-ready-wrapper-fileset'

// oxlint-disable-next-line no-control-regex -- OSC markers are delimited by ESC and BEL bytes
const EXIT_MARKER = /\x1b\]777;orca-shell-exit:(\d+)\x07/g
const has = (shell: string): boolean =>
  process.platform !== 'win32' && spawnSync(shell, ['--version']).status === 0

let root = ''
let home = ''

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-exit-hooks-'))
  home = mkdtempSync(join(tmpdir(), 'orca-exit-home-'))
  for (const [path, content] of buildLocalShellReadyWrapperFiles(root)) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
  }
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
})

type Launch = { file?: string; args: string[]; input?: string; env?: Record<string, string> }

const LAUNCHES: Record<string, (status: number) => Launch> = {
  bash: (status) => ({
    args: ['--noprofile', '--rcfile', join(root, 'bash', 'rcfile'), '-i'],
    input: `exit ${status}\n`
  }),
  zsh: (status) => ({
    args: ['-i'],
    input: `true\nexit ${status}\n`,
    env: { ZDOTDIR: join(root, 'zsh'), ORCA_SHELL_FEATURES: 'markers' }
  }),
  // bash as sh (POSIX mode): the only sh the ENV file arms.
  sh: (status) => ({
    file: 'bash',
    args: ['--posix', '-i'],
    input: `exit ${status}\n`,
    env: { ENV: join(root, 'sh', 'env') }
  })
}

function run(
  shell: string,
  launch: Launch,
  wsl: boolean
): { status: number | null; markers: string[] } {
  const result = spawnSync(launch.file ?? shell, launch.args, {
    input: launch.input ?? '',
    encoding: 'utf8',
    timeout: 5000,
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: home,
      TERM: 'xterm',
      ...launch.env,
      ...(wsl ? { WSL_DISTRO_NAME: 'Ubuntu' } : {})
    }
  })
  return {
    status: result.status,
    markers: [...`${result.stdout}${result.stderr}`.matchAll(EXIT_MARKER)].map((m) => m[1])
  }
}

describe.each(Object.keys(LAUNCHES).filter((shell) => has(LAUNCHES[shell](0).file ?? shell)))(
  '%s in a WSL bridge pane',
  (shell) => {
    it('reports its own exit with its status', () => {
      expect(run(shell, LAUNCHES[shell](3), true)).toEqual({ status: 3, markers: ['3'] })
    })
  }
)

describe.skipIf(!has('bash'))('a user EXIT trap in bash', () => {
  it('is kept, and `exit` still reports its status', () => {
    writeFileSync(join(home, '.bash_profile'), "trap 'echo USER-TRAP' EXIT\n")
    try {
      const result = spawnSync('bash', ['--rcfile', join(root, 'bash', 'rcfile'), '-i'], {
        input: 'exit 2\n',
        encoding: 'utf8',
        timeout: 5000,
        env: {
          PATH: process.env.PATH ?? '/usr/bin:/bin',
          HOME: home,
          TERM: 'xterm',
          WSL_DISTRO_NAME: 'Ubuntu'
        }
      })
      expect(result.stdout).toContain('USER-TRAP')
      expect(
        [...`${result.stdout}${result.stderr}`.matchAll(EXIT_MARKER)].map((m) => m[1])
      ).toEqual(['2'])
    } finally {
      rmSync(join(home, '.bash_profile'), { force: true })
    }
  })
})

describe.skipIf(!has('zsh'))('a bridge pane whose login shell is zsh', () => {
  const bin = (): string => join(home, 'bin')

  beforeAll(() => {
    const stub = (name: string, body: string): void =>
      writeFileSync(join(bin(), name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    mkdirSync(bin())
    // Interactive without a terminal, so .zshrc and the prompt hooks run.
    stub('zsh', `PATH="$REAL_PATH" exec zsh -i "$@"`)
    stub('getent', `echo "dev:x:1000:1000::${home}:${bin()}/zsh"`)
    writeFileSync(
      join(home, '.zshrc'),
      'export CODEX_HOME=/user/codex OPENCODE_CONFIG_DIR=/user/opencode\n'
    )
  })

  afterAll(() => rmSync(join(home, '.zshrc'), { force: true }))

  const chosen = {
    CODEX_HOME: '/orca/codex',
    ORCA_CODEX_HOME: '/orca/codex',
    OPENCODE_CONFIG_DIR: '/orca/opencode',
    ORCA_OPENCODE_CONFIG_DIR: '/orca/opencode'
  }
  const defaultHome = { CODEX_HOME: '~/.codex', ORCA_CODEX_HOME: '~/.codex' }
  const ready = { ORCA_SHELL_FEATURES: 'ready' }

  it.each([
    {
      pane: 'accounts chosen in Orca',
      env: chosen,
      homes: '/orca/codex /orca/opencode',
      osc: true
    },
    {
      pane: "no account chosen, so the distro's own folder is passed",
      env: { ...chosen, ...defaultHome },
      homes: '/user/codex /orca/opencode',
      osc: true
    },
    {
      pane: 'no account chosen and no OpenCode folder',
      env: defaultHome,
      homes: '/user/codex /user/opencode',
      osc: false
    },
    {
      pane: 'a startup command and no account chosen',
      env: { ...defaultHome, ...ready },
      homes: '/user/codex /user/opencode',
      osc: true
    }
  ])('keeps the right config after .zshrc with $pane', ({ env, homes, osc }) => {
    const path = process.env.PATH ?? '/usr/bin:/bin'
    const { stdout } = spawnSync('sh', ['-c', buildWslInteractiveLoginShellCommand()], {
      input: 'echo "homes: $CODEX_HOME $OPENCODE_CONFIG_DIR"\nexit\n',
      encoding: 'utf8',
      timeout: 5000,
      env: {
        PATH: `${bin()}:${path}`,
        REAL_PATH: path,
        HOME: home,
        TERM: 'xterm',
        WSL_DISTRO_NAME: 'Ubuntu',
        ORCA_SHELL_READY_ROOT: root,
        ...Object.fromEntries(Object.entries(env).map(([k, v]) => [k, v.replace('~', home)]))
      }
    })
    expect(stdout).toContain(`homes: ${homes}\n`)
    expect(stdout.includes('\x1b]133;C\x07')).toBe(osc)
  })

  it('restores the rest and gets ready when .zshrc makes a variable readonly or traps errors', () => {
    const readonlyHome = join(home, 'readonly')
    mkdirSync(readonlyHome)
    writeFileSync(
      join(readonlyHome, '.zshrc'),
      'typeset -rx OPENCODE_CONFIG_DIR=/user/opencode\nHISTFILE=/dev/null\nreadonly HISTFILE\ntrap exit ZERR\n'
    )
    const { stdout } = spawnSync('zsh', ['-i'], {
      input: 'echo "homes: $CODEX_HOME $OPENCODE_CONFIG_DIR ${widgets[zle-line-init]}"\nexit\n',
      encoding: 'utf8',
      timeout: 5000,
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: readonlyHome,
        TERM: 'xterm',
        ZDOTDIR: join(root, 'zsh'),
        ORCA_SHELL_FEATURES: 'overlay,markers,ready',
        ORCA_HISTFILE: join(readonlyHome, 'history'),
        ...chosen
      }
    })
    expect(stdout).toContain('homes: /orca/codex /user/opencode user:__orca_prompt_mark\n')
  })

  it('restores Orca HISTFILE after .zshrc overwrites it without enabling OSC 133 markers', () => {
    const histHome = join(home, 'hist-override')
    mkdirSync(histHome)
    writeFileSync(join(histHome, '.zshrc'), 'HISTFILE=/user/histfile\n')
    const { stdout } = spawnSync('sh', ['-c', buildWslInteractiveLoginShellCommand()], {
      input: 'echo "hist: $HISTFILE|${ORCA_HISTFILE-unset}"\nexit\n',
      encoding: 'utf8',
      timeout: 5000,
      env: {
        PATH: `${bin()}:${process.env.PATH ?? '/usr/bin:/bin'}`,
        REAL_PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: histHome,
        TERM: 'xterm',
        WSL_DISTRO_NAME: 'Ubuntu',
        ORCA_SHELL_READY_ROOT: root,
        HISTFILE: '/orca/worktree-history',
        ORCA_HISTFILE: '/orca/worktree-history'
      }
    })
    expect(stdout).toContain('hist: /orca/worktree-history|unset\n')
    expect(stdout.includes('\x1b]133;C\x07')).toBe(false)
  })
})

// Ubuntu's /bin/sh. dash has no $BASHPID to skip a subshell's exit, so it gets no `exit` wrapper.
// dash has no --version; find it on PATH instead.
const DASH =
  process.platform === 'win32'
    ? ''
    : spawnSync('sh', ['-c', 'command -v dash'], { encoding: 'utf8' }).stdout.trim()

describe.skipIf(!DASH)('dash in a WSL bridge pane', () => {
  const dash = DASH

  it("keeps a user's EXIT trap from their ENV file", () => {
    const userEnv = join(home, 'user-env.sh')
    writeFileSync(userEnv, "trap 'echo USER-TRAP' EXIT\n")
    try {
      const result = spawnSync(dash, ['-i'], {
        input: 'exit 2\n',
        encoding: 'utf8',
        timeout: 5000,
        env: {
          PATH: process.env.PATH ?? '/usr/bin:/bin',
          HOME: home,
          ENV: join(root, 'sh', 'env'),
          ORCA_WSL_USER_ENV: userEnv,
          WSL_DISTRO_NAME: 'Ubuntu'
        }
      })
      expect(result.stdout).toContain('USER-TRAP')
    } finally {
      rmSync(userEnv, { force: true })
    }
  })
})
