/** WSL bash wrapper readiness: one marker per pane, and one even when a profile execs another shell (#62268). */
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getBashShellReadyRcfileContent } from './local-pty-shell-ready-bash-rcfile'
import {
  selectForegroundGroupCommandLines,
  selectLiveForegroundCommandLines
} from '../foreground/remote-evidence'
import { readOwnedLocalPtyForegroundCommandLines } from './local-pty-foreground-command-lines'
import {
  decideCustomCliForegroundCommand,
  isShellScriptWrapperCommandLine,
  readCustomCliPromptForegroundEvidence,
  resolveCustomCliPromptScriptTarget
} from '../../runtime/workspaces/startup/custom-cli-prompt-readiness'
import type { ProcessTableRow } from '#shared/process-observation/tables/process-table-snapshot'
import type * as pty from 'node-pty'

const MARKER = '\x1b]777;orca-shell-ready\x07'
const BASHES = ['bash', '/bin/bash'].filter(
  (bash) => process.platform !== 'win32' && spawnSync(bash, ['--version']).status === 0
)
// Vitest needs a row to register the skipped suite.
const BASH_CASES = BASHES.length === 0 ? ['bash'] : BASHES

const markerCount = (output: string): number => output.split(MARKER).length - 1

describe.skipIf(BASHES.length === 0).each(BASH_CASES)('bash wrapper ready marker (%s)', (bash) => {
  let home: string

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'orca-bash-ready-'))
  })

  afterEach(() => {
    rmSync(home, { recursive: true, force: true })
  })

  function run(
    profile: string,
    input: string,
    extraEnv: Record<string, string> = {},
    loginFile = '.bash_profile',
    editRcfile: (rcfile: string) => string = (rcfile) => rcfile
  ): string {
    const wrapperRoot = join(home, 'wrappers')
    const rcfile = join(wrapperRoot, 'bash', 'rcfile')
    mkdirSync(join(wrapperRoot, 'bash'), { recursive: true })
    mkdirSync(join(wrapperRoot, 'zsh'), { recursive: true })
    writeFileSync(join(wrapperRoot, 'zsh', '.zshenv'), '')
    writeFileSync(join(home, loginFile), profile)
    writeFileSync(rcfile, editRcfile(getBashShellReadyRcfileContent()))
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: home,
      TERM: 'xterm',
      ORCA_SHELL_FEATURES: 'ready',
      ...extraEnv
    }
    const result = spawnSync(bash, ['--noprofile', '--rcfile', rcfile, '-i'], {
      input,
      encoding: 'utf8',
      env,
      timeout: 5000
    })
    expect(result.error).toBeUndefined()
    return `${result.stdout}${result.stderr}`
  }

  function stubShell(name = 'zsh'): string {
    const shell = join(home, name)
    // Stands in for a login shell: announce, then run the line the host typed.
    writeFileSync(
      shell,
      '#!/bin/sh\necho "STARTED:${ZDOTDIR-}|${ORCA_ORIG_ZDOTDIR-}|${ORCA_SHELL_FEATURES-}|${ORCA_HISTFILE-}|"\nread line\necho "RAN:$line"\n'
    )
    chmodSync(shell, 0o755)
    return shell
  }

  it('marks readiness once at the first prompt, not at every prompt', () => {
    const output = run('', 'true\ntrue\nexit 0\n', { WSL_DISTRO_NAME: 'Ubuntu' })
    expect(markerCount(output)).toBe(1)
    // The guard is gone before the command-lifecycle trap arms, so commands still get their C mark.
    expect(output).toContain('\x1b]133;C\x07')
  })

  it('marks readiness before an exec in a file the profile sources, and restores functrace', () => {
    const zsh = stubShell()
    writeFileSync(join(home, '.bashrc'), `exec "${zsh}"\n`)
    const viaBashrc = run('. "$HOME/.bashrc"\n', 'claude\n', { WSL_DISTRO_NAME: 'Ubuntu' })
    expect(markerCount(viaBashrc)).toBe(1)
    expect(viaBashrc).toContain('RAN:claude')

    writeFileSync(join(home, '.bashrc'), '')
    const plain = run('', 'case $- in *T*) echo FT-ON;; *) echo FT-OFF;; esac\nexit 0\n', {
      WSL_DISTRO_NAME: 'Ubuntu'
    })
    expect(plain).toContain('FT-OFF')
  })

  it('hands only an exec to zsh to the zsh wrapper, and asks for one ready marker', () => {
    const wrapper = join(home, 'wrappers', 'zsh')
    const zsh = stubShell()
    // zsh must not adopt bash's history file: it would trim it to its own SAVEHIST.
    expect(run(`exec "${zsh}"\n`, 'claude\n', { ORCA_HISTFILE: join(home, 'hist') })).toContain(
      `STARTED:${wrapper}||overlay,markers,ready||`
    )
    // The exec guard already marked this one.
    const wsl = run(`exec "${zsh}"\n`, 'claude\n', { WSL_DISTRO_NAME: 'Ubuntu' })
    expect(markerCount(wsl)).toBe(1)
    expect(wsl).toContain(`STARTED:${wrapper}||overlay,markers||`)

    // A default set by a sourced file is the user's ZDOTDIR.
    writeFileSync(join(home, 'env.sh'), 'export ZDOTDIR="${ZDOTDIR:-$HOME/zd}"\n')
    expect(run('. "$HOME/env.sh"\nexec -a zsh -l $SHELL\n', 'claude\n', { SHELL: zsh })).toContain(
      `STARTED:${wrapper}|${join(home, 'zd')}|overlay,markers,ready||`
    )

    // fish or tmux never consumes the handoff, so it would keep these variables for its whole session.
    expect(run(`exec "${stubShell('tmux')}"\nexec zsh\n`, 'claude\n')).toContain('STARTED:||||')
    // zsh -f reads no .zshenv, so the wrapper could not take them back either.
    expect(run(`exec "${zsh}" -f\n`, 'claude\n')).toContain('STARTED:||||')
    // An exec that fails gives back the user's ZDOTDIR and bash's history file.
    expect(
      run(
        'shopt -s execfail\nexec /nonexistent/zsh\n',
        'echo "BACK:$ZDOTDIR|${ORCA_ORIG_ZDOTDIR-}|${ORCA_SHELL_FEATURES-}|${ORCA_HISTFILE-}|"\nexit 0\n',
        { ZDOTDIR: home, ORCA_HISTFILE: join(home, 'hist') }
      )
    ).toContain(`BACK:${home}|||${join(home, 'hist')}|`)
  })

  it('makes codex read auth.json only from an Orca account home, never from the home of the user', () => {
    const codex = join(home, 'codex')
    writeFileSync(codex, '#!/bin/sh\n[ "$1" = --help ] || echo "ARGS:$*:"\n')
    chmodSync(codex, 0o755)
    const resumeIn = (codexHome: string): string =>
      run(`PATH="${home}:$PATH"\n`, 'codex resume abc\nexit 0\n', { ORCA_CODEX_HOME: codexHome })

    expect(resumeIn(join(home, '.codex'))).toContain('ARGS:resume abc:')
    const forced = 'ARGS:-c cli_auth_credentials_store=file resume abc:'
    // An accounts folder behind a symlink is stored under its resolved name.
    const account = join(home, 'my logins', 'a1', 'home')
    mkdirSync(account, { recursive: true })
    expect(resumeIn(account)).toContain('ARGS:resume abc:')
    writeFileSync(join(account, '.orca-managed-home'), 'a1\n')
    expect(resumeIn(account)).toContain(forced)
    renameSync(join(account, '.orca-managed-home'), join(account, '.orca-managed-home-linked'))
    expect(resumeIn(account)).toContain(forced)
  })
})

it('produces script argv through the foreground group selector and rejects idle shells with background jobs', async () => {
  const wrapperRows: ProcessTableRow[] = [
    { pid: 100, ppid: 1, pgid: 100, tpgid: 200, tty: 'pts/1', stat: 'Ss', command: 'bash' },
    {
      pid: 200,
      ppid: 100,
      pgid: 200,
      tpgid: 200,
      tty: 'pts/1',
      stat: 'S+',
      command: 'bash /opt/bin/my-wrapper --fixed'
    },
    { pid: 201, ppid: 200, pgid: 201, tpgid: 200, tty: 'pts/1', stat: 'S', command: 'sleep 60' }
  ]
  const producedWrapper = selectForegroundGroupCommandLines(wrapperRows, 100, 'bash')
  expect(producedWrapper).toEqual(['bash /opt/bin/my-wrapper --fixed'])

  // Consumer runs against the REAL selector output via a controller-shaped inspectProcess stub.
  const daemonLikeController = (rows: ProcessTableRow[]) => ({
    confirmShellForeground: vi.fn(async () => false),
    inspectProcess: vi.fn(
      async (_ptyId: string, options?: { includeForegroundCommandLines?: boolean }) => ({
        foregroundProcess: 'bash',
        hasChildProcesses: true,
        ...(options?.includeForegroundCommandLines
          ? { foregroundCommandLines: selectForegroundGroupCommandLines(rows, 100, 'bash') }
          : {})
      })
    )
  })
  const flags = { shellInFrontByPaint: false, attributedPaint: false }
  expect(
    await readCustomCliPromptForegroundEvidence(
      'pty-1',
      flags,
      daemonLikeController(wrapperRows),
      async () => 'bash',
      '/opt/bin/my-wrapper'
    )
  ).toBe(true)

  // Idle interactive shell at prompt (tpgid == root.pgid) with a background child (pgid != tpgid).
  const idleRows: ProcessTableRow[] = [
    { pid: 100, ppid: 1, pgid: 100, tpgid: 100, tty: 'pts/1', stat: 'Ss+', command: 'bash' },
    { pid: 150, ppid: 100, pgid: 150, tpgid: 100, tty: 'pts/1', stat: 'S', command: 'sleep 99' }
  ]
  expect(selectForegroundGroupCommandLines(idleRows, 100, 'bash')).toEqual(['bash'])
  expect(
    await readCustomCliPromptForegroundEvidence(
      'pty-1',
      flags,
      daemonLikeController(idleRows),
      async () => 'bash',
      '/opt/bin/my-wrapper'
    )
  ).toBe(false)

  // Even if idle shell argv reaches the consumer, script matcher refuses it.
  expect(
    selectLiveForegroundCommandLines(
      [{ pid: 100, ppid: 1, pgid: 100, tpgid: 100, tty: 'pts/1', stat: 'S+', command: 'bash' }],
      [],
      'bash'
    )
  ).toEqual(['bash'])
  expect(
    decideCustomCliForegroundCommand({
      ...flags,
      foreground: 'bash',
      shellConfirmedForeground: null,
      expectedScript: '/opt/bin/my-wrapper',
      foregroundCommandLines: ['bash']
    })
  ).toBe(false)
})

it('re-proves PTY process and incarnation ownership after awaiting the argv snapshot', async () => {
  const makeFakePty = (pid: number): pty.IPty =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ownership helper only compares PTY reference identity.
    ({ pid }) as unknown as pty.IPty
  const procA = makeFakePty(1001)
  const procB = makeFakePty(2002)
  const scriptLines = ['bash /opt/bin/my agent.sh']

  // Unchanged ownership publishes foreground evidence and script argv.
  const intact = await readOwnedLocalPtyForegroundCommandLines(
    {
      id: 'pane-1',
      proc: procA,
      incarnation: 'inc-1',
      foregroundProcess: 'bash',
      childProcessEvidence: 'children'
    },
    {
      readCommandLines: async () => scriptLines,
      getProcess: () => procA,
      getIncarnation: () => 'inc-1'
    }
  )
  expect(intact).toEqual({
    foregroundProcess: 'bash',
    hasChildProcesses: true,
    childProcessEvidence: 'children',
    foregroundCommandLines: scriptLines
  })

  // PTY object replaced mid-await: must return unverifiable, never scriptLines or old foreground.
  let currentProc: pty.IPty = procA
  const replaced = await readOwnedLocalPtyForegroundCommandLines(
    {
      id: 'pane-1',
      proc: procA,
      incarnation: 'inc-1',
      foregroundProcess: 'bash',
      childProcessEvidence: 'children'
    },
    {
      readCommandLines: async () => {
        currentProc = procB
        return scriptLines
      },
      getProcess: () => currentProc,
      getIncarnation: () => 'inc-1'
    }
  )
  expect(replaced).toEqual({
    foregroundProcess: null,
    hasChildProcesses: true,
    childProcessEvidence: 'unverifiable'
  })

  // Incarnation swapped mid-await (PTY exited): same unverifiable contract.
  let currentIncarnation: string | undefined = 'inc-1'
  const swapped = await readOwnedLocalPtyForegroundCommandLines(
    {
      id: 'pane-1',
      proc: procA,
      incarnation: 'inc-1',
      foregroundProcess: 'bash',
      childProcessEvidence: 'children'
    },
    {
      readCommandLines: async () => {
        currentIncarnation = undefined
        return scriptLines
      },
      getProcess: () => procA,
      getIncarnation: () => currentIncarnation
    }
  )
  expect(swapped).toEqual({
    foregroundProcess: null,
    hasChildProcesses: true,
    childProcessEvidence: 'unverifiable'
  })

  // Missing argv lines with intact ownership omit foregroundCommandLines rather than adding undefined.
  const noLines = await readOwnedLocalPtyForegroundCommandLines(
    {
      id: 'pane-1',
      proc: procA,
      incarnation: 'inc-1',
      foregroundProcess: 'bash',
      childProcessEvidence: 'no-children'
    },
    {
      readCommandLines: async () => undefined,
      getProcess: () => procA,
      getIncarnation: () => 'inc-1'
    }
  )
  expect(noLines).toEqual({
    foregroundProcess: 'bash',
    hasChildProcesses: false,
    childProcessEvidence: 'no-children'
  })
})

describe('custom CLI shell option follow-up boundaries', () => {
  it('refuses fish value options and clustered option values as script targets', async () => {
    const base = { localHome: '/home/local', isRemoteScope: false, remainingBudgetMs: 10_000 }
    const lookup = async () => null
    const argCases: [string, string[], string | null][] = [
      ['fish', ['-d', 'info'], null],
      ['fish', ['--debug', 'info'], null],
      ['fish', ['-p', '/tmp/p'], null],
      ['fish', ['--profile', '/tmp/p'], null],
      ['fish', ['--profile-startup', '/tmp/p'], null],
      ['fish', ['-f', 'x'], null],
      ['fish', ['-D', '5'], null],
      ['fish', ['-o', '/tmp/dbg'], null],
      ['fish', ['-ip', '/tmp/p'], null],
      ['fish', ['--command', '/opt/bin/wrapper'], null],
      ['fish', ['--command=/opt/bin/wrapper'], null],
      ['fish', ['-p/tmp/p', '/opt/bin/wrapper'], '/opt/bin/wrapper'],
      ['bash', ['-ieo', 'pipefail'], null],
      ['bash', ['-eo', 'pipefail'], null],
      ['bash', ['-eo', 'pipefail', '/opt/bin/wrapper'], '/opt/bin/wrapper'],
      ['bash', ['-oe', 'pipefail', '/opt/bin/wrapper'], '/opt/bin/wrapper'],
      ['bash', ['-opipefail', '/opt/bin/wrapper'], null],
      ['bash', ['-ois', 'pipefail'], null],
      ['bash', ['-oc', 'echo hi'], null],
      ['bash', ['-O', 'nullglob', '/opt/bin/wrapper'], '/opt/bin/wrapper'],
      ['pwsh', ['-ep', 'Bypass', '-File', '/x.ps1'], '/x.ps1'],
      ['pwsh', ['-ex', 'Bypass', '-File', '/x.ps1'], '/x.ps1'],
      ['pwsh', ['-ep', 'Bypass', '-NoExit', '-File', '/x.ps1'], null],
      ['pwsh', ['-wd', 'C:\\dir', '-File', 'C:\\s.ps1'], 'C:\\s.ps1'],
      ['pwsh', ['-CustomPipeName', 'pipe1', '-File', '/x.ps1'], '/x.ps1'],
      ['pwsh', ['-NoLogo', '-ConfigurationFile', 'C:\\c.pssc'], null],
      ['pwsh', ['-Version', '5.1'], null],
      ['pwsh', ['-ConfigurationFile', 'C:\\c.pssc', '-File', '/x.ps1'], '/x.ps1']
    ]
    for (const [command, commandArgs, expected] of argCases) {
      expect(
        await resolveCustomCliPromptScriptTarget({ ...base, command, commandArgs }, lookup)
      ).toBe(expected)
    }
  })

  it('matches script argv with option values and refuses ambiguous or option-only lines', () => {
    const lineCases: [string, string, boolean][] = [
      ['bash --rcfile /tmp/custom rc agent -i', 'agent', false],
      ['bash -ieo pipefail', 'pipefail', false],
      ['bash -eo pipefail /opt/bin/wrapper', '/opt/bin/wrapper', true],
      ['bash -oe pipefail /opt/bin/wrapper', '/opt/bin/wrapper', true],
      ['bash -opipefail /opt/bin/wrapper', '/opt/bin/wrapper', false],
      ['bash -ois pipefail', 'pipefail', false],
      ['pwsh -ep Bypass -NoExit -File /x.ps1', '/x.ps1', false],
      ['pwsh -ep Bypass -File /x.ps1', '/x.ps1', true],
      ['pwsh -wd C:\\dir -File C:\\s.ps1', 'C:\\s.ps1', true],
      ['pwsh -CustomPipeName pipe1 -File /x.ps1', '/x.ps1', true],
      ['pwsh -NoLogo -ConfigurationFile C:\\c.pssc', 'C:\\c.pssc', false],
      ['pwsh -ConfigurationFile C:\\c.pssc -File /x.ps1', '/x.ps1', true],
      ['fish -p /tmp/p', '/tmp/p', false],
      ['fish --command /opt/bin/wrapper', '/opt/bin/wrapper', false],
      ['fish -C /opt/bin/wrapper', '/opt/bin/wrapper', false],
      ['-fish -C /opt/bin/wrapper', '/opt/bin/wrapper', false],
      ['-fish --profile /tmp/p', '/tmp/p', false],
      ['fish -p/tmp/p /opt/bin/wrapper', '/opt/bin/wrapper', true]
    ]
    for (const [line, target, expected] of lineCases) {
      expect(isShellScriptWrapperCommandLine(line, target)).toBe(expected)
    }
  })
})
