// A WSL bridge pane's guest shell reports its own exit, with its status; real shells run the hooks.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildLocalShellReadyWrapperFiles } from '../../providers/local-pty/local-pty-shell-ready-wrapper-fileset'
import { getWslFishInitCommand } from '../../../shared/shell/wsl/wsl-login-shell-command'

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

    it("reports no subshell's exit, only the shell's own", () => {
      const launch = LAUNCHES[shell](4)
      expect(run(shell, { ...launch, input: `(exit 5)\n${launch.input}` }, true)).toEqual({
        status: 4,
        markers: ['4']
      })
    })

    it('reports nothing outside WSL', () => {
      expect(run(shell, LAUNCHES[shell](3), false).markers).toEqual([])
    })
  }
)

describe.skipIf(!has('fish'))('fish in a WSL bridge pane', () => {
  it('reports its own exit with its status', () => {
    expect(run('fish', { args: ['-C', getWslFishInitCommand(), '-c', 'exit 4'] }, true)).toEqual({
      status: 4,
      markers: ['4']
    })
  })
})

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

  it('reports no exit of its own, so the pane keeps the full stop wait', () => {
    expect(run(dash, { ...LAUNCHES.sh(3), file: dash, args: ['-i'] }, true)).toEqual({
      status: 3,
      markers: []
    })
  })
})
