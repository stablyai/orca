import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getDaemonBashShellReadyRcfileContent } from '../daemon-bash-shell-ready-rcfile'
import { getBashShellReadyRcfileContent } from '../../../providers/local-pty/local-pty-shell-ready-bash-rcfile'
import { POSIX_SHELL_STARTUP_COMMAND_ENV } from '../../../pty/shell-startup/posix-shell-startup-command'

const hasBash = process.platform !== 'win32' && spawnSync('bash', ['--version']).status === 0
const itWithBash = hasBash ? it : it.skip
const bashMajor = hasBash
  ? Number(spawnSync('bash', ['-lc', 'printf %s "${BASH_VERSINFO[0]}"']).stdout)
  : 0
const bashMinor = hasBash
  ? Number(spawnSync('bash', ['-lc', 'printf %s "${BASH_VERSINFO[1]}"']).stdout)
  : 0
const LEGACY_GATE = 'BASH_VERSINFO[0] > 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] >= 1)'
const bashPreservesOddTerminalBackslash = bashMajor > 4 || (bashMajor === 4 && bashMinor >= 4)
const LIFECYCLE_MARKER = new RegExp(
  `${String.fromCharCode(27)}]133;(?:A|C|D;[0-9]+)${String.fromCharCode(7)}`,
  'g'
)

function runInteractiveBash(
  profile: string,
  tempHome: string,
  input = 'true\nfalse\nexit 0\n',
  rcfileContent = getDaemonBashShellReadyRcfileContent(),
  bash = 'bash',
  extraEnv: NodeJS.ProcessEnv = {}
): string {
  const rcfile = join(tempHome, 'rcfile')
  writeFileSync(join(tempHome, '.bash_profile'), `unset PROMPT_COMMAND; PS0=''\n${profile}`)
  writeFileSync(rcfile, rcfileContent)
  // Why: the launcher must not source the test profile or a runner's BASH_ENV itself.
  const { BASH_ENV: _bashEnv, ENV: _env, ...inheritedEnv } = process.env
  const result = spawnSync(
    bash,
    ['--noprofile', '--norc', '-c', '"$BASH" --noprofile --rcfile "$1" -i 2>&1', 'bash', rcfile],
    {
      input,
      encoding: 'utf8',
      env: {
        ...inheritedEnv,
        HOME: tempHome,
        ORCA_SHELL_FEATURES: 'ready',
        TERM: 'xterm',
        ...extraEnv
      },
      timeout: 5000
    }
  )
  expect(result.error, result.stdout).toBeUndefined()
  expect(result.status, result.stdout).toBe(0)
  return result.stdout
}

function expectLifecycle(output: string, secondExitCode = 1): void {
  expect(output).not.toContain('syntax error')
  expect(output.match(LIFECYCLE_MARKER)).toEqual([
    '\x1b]133;A\x07',
    '\x1b]133;C\x07',
    '\x1b]133;D;0\x07',
    '\x1b]133;A\x07',
    '\x1b]133;C\x07',
    `\x1b]133;D;${secondExitCode}\x07`,
    '\x1b]133;A\x07',
    '\x1b]133;C\x07'
  ])
}

describe.skipIf(process.platform === 'win32')('bash PROMPT_COMMAND composition', () => {
  let tempHome: string

  beforeEach(() => {
    tempHome = mkdtempSync(join(tmpdir(), 'bash-prompt-command-'))
  })

  afterEach(() => {
    rmSync(tempHome, { recursive: true, force: true })
  })

  itWithBash.each([
    ['local PTY', 'false', getBashShellReadyRcfileContent],
    ['local PTY', 'true', getBashShellReadyRcfileContent],
    ['daemon', 'false', getDaemonBashShellReadyRcfileContent],
    ['daemon', 'true', getDaemonBashShellReadyRcfileContent]
  ] as const)(
    'keeps set -e alive after a DEBUG trap in %s returns %s',
    (_name, result, getRcfile) => {
      const output = runInteractiveBash(
        `trap 'if [[ "$BASH_COMMAND" == ": probe" ]]; then echo TRAP_RAN; ${result}; fi' DEBUG`,
        tempHome,
        'set -e\n: probe\necho SURVIVED\nexit 0\n',
        getRcfile()
      )
      expect(output).toContain('TRAP_RAN\n')
      expect(output.replaceAll('\x07', '\n').split('\n')).toContain('SURVIVED')
      expect(output).not.toContain('pop_var_context')
    }
  )

  itWithBash.each([
    ['local PTY', getBashShellReadyRcfileContent],
    ['daemon', getDaemonBashShellReadyRcfileContent]
  ])('honors extdebug command vetoes in %s with lifecycle hooks', (_name, getRcfile) => {
    const output = runInteractiveBash(
      `shopt -s extdebug
trap 'if [[ "$BASH_COMMAND" == "echo SKIP_ME" ]]; then false; fi' DEBUG`,
      tempHome,
      'echo SKIP_ME\necho CONTROL\nexit 0\n',
      getRcfile(),
      'bash',
      {
        ORCA_SHELL_FEATURES: 'codex',
        _ORCA_SHELL_LIFECYCLE_BINDING: 'extdebug',
        _ORCA_SHELL_LIFECYCLE_STATE: join(tempHome, 'state')
      }
    )
    const lines = output.replaceAll('\x07', '\n').split('\n')
    expect(lines).toContain('CONTROL')
    expect(lines).not.toContain('SKIP_ME')
  })

  itWithBash('keeps private lifecycle frames independent of public ble.sh markers', () => {
    const output = runInteractiveBash(
      '_ble_attached=1\nblehook() { return 0; }',
      tempHome,
      '__orca_osc133_command_start\n__orca_osc133_command_end 0\n__orca_osc133_precmd\nexit 0\n',
      getDaemonBashShellReadyRcfileContent(),
      'bash',
      {
        ORCA_SHELL_FEATURES: 'codex',
        _ORCA_SHELL_LIFECYCLE_BINDING: 'ble-fixture',
        _ORCA_SHELL_LIFECYCLE_STATE: join(tempHome, 'state')
      }
    )
    expect(output.match(LIFECYCLE_MARKER)).toBeNull()
    expect(output).toContain('ble-fixture;1;prompt')
    expect(output).toContain('ble-fixture;2;running')
    expect(output).toContain('ble-fixture;3;prompt')
  })

  itWithBash.each([
    ['local', false, false],
    ['codex', false, false],
    ['codex', true, false],
    ['ready', false, false],
    ['ready', true, false],
    ['codex', false, true],
    ['codex', true, true]
  ] as const)(
    'preserves incoming DEBUG status (%s legacy=%s functrace=%s)',
    (features, legacy, functrace) => {
      const legacyGate = 'BASH_VERSINFO[0] > 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] >= 1)'
      const profile = `unset HISTFILE; PS1='DEBUG_PROMPT> '\n${functrace ? 'set -T' : ''}\ntrap 'printf "DEBUG_STATUS:%s:%s\\n" "$?" "$BASH_COMMAND"' DEBUG`
      const wrapper =
        features === 'local'
          ? getBashShellReadyRcfileContent()
          : getDaemonBashShellReadyRcfileContent()
      const output = runInteractiveBash(
        profile,
        tempHome,
        'false; : __orca_nonzero_probe\ntrue; : __orca_zero_probe\nexit 0\n',
        legacy ? wrapper.replaceAll(legacyGate, '0') : wrapper,
        'bash',
        {
          ORCA_SHELL_FEATURES: features === 'local' ? 'ready' : features,
          _ORCA_SHELL_LIFECYCLE_BINDING: 'debug-status-fixture',
          _ORCA_SHELL_LIFECYCLE_STATE: join(tempHome, 'state')
        }
      )
      expect(output).toContain('DEBUG_STATUS:1:: __orca_nonzero_probe')
      expect(output).toContain('DEBUG_STATUS:0:: __orca_zero_probe')
    }
  )

  itWithBash('normalizes trailing separators with errexit enabled', () => {
    const output = runInteractiveBash(
      'set -e\nPROMPT_COMMAND=\'printf "PROMPT_ERREXIT\\n"; ;\t\n;;  \'\n',
      tempHome,
      'true\ntrue\nexit 0\n'
    )

    expect(output.match(/PROMPT_ERREXIT\r?\n/g)).toHaveLength(3)
    expectLifecycle(output, 0)
  })

  itWithBash('finishes lifecycle after a top-level return in an inherited hook', () => {
    const output = runInteractiveBash(
      'PROMPT_COMMAND=\'printf "PROMPT_RETURN\\n"; true && return 0\'\n',
      tempHome
    )

    expect(output.match(/PROMPT_RETURN\r?\n/g)).toHaveLength(3)
    expectLifecycle(output)
  })

  itWithBash('composes an unset PROMPT_COMMAND with nounset enabled', () => {
    const output = runInteractiveBash('set -u\nunset PROMPT_COMMAND\n', tempHome)

    expect(output).not.toContain('unbound variable')
    expectLifecycle(output)
  })

  itWithBash('passes the foreground status to every array element', () => {
    const profile = `__status_a() { printf 'PROMPT_ARRAY_STATUS_A:%s\\n' "$?"; return 7; }
__status_b() { printf 'PROMPT_ARRAY_STATUS_B:%s\\n' "$?"; }
PROMPT_COMMAND=(__status_a __status_b)
`
    const output = runInteractiveBash(profile, tempHome)

    expect([...output.matchAll(/PROMPT_ARRAY_STATUS_A:(\d+)/g)].map((match) => match[1])).toEqual([
      '0',
      '0',
      '1'
    ])
    expect([...output.matchAll(/PROMPT_ARRAY_STATUS_B:(\d+)/g)].map((match) => match[1])).toEqual([
      '0',
      '0',
      '1'
    ])
    expectLifecycle(output)
  })

  itWithBash('keeps a scalar ending in an odd backslash isolated from Orca hooks', () => {
    const profile = String.raw`PROMPT_COMMAND='printf "PROMPT_BACKSLASH:<%s>\n" safe \'
`
    const output = runInteractiveBash(profile, tempHome)

    expect(output.split('PROMPT_BACKSLASH:<safe>')).toHaveLength(4)
    expect(output.split('PROMPT_BACKSLASH:<\\>')).toHaveLength(
      bashPreservesOddTerminalBackslash ? 4 : 1
    )
    expect(output).not.toContain('PROMPT_BACKSLASH:<__orca_')
    expectLifecycle(output)
  })

  itWithBash.each([
    ['space', 'foo\\ ', 'foo '],
    ['semicolon', 'foo\\;', 'foo;']
  ])('preserves an escaped trailing %s', (_name, command, expected) => {
    const profile = `PROMPT_COMMAND='printf "PROMPT_ESCAPED:<%s>\\n" ${command}'\n`
    const output = runInteractiveBash(profile, tempHome)

    expect(output.split(`PROMPT_ESCAPED:<${expected}>`)).toHaveLength(4)
    expectLifecycle(output)
  })

  itWithBash('preserves BASH_REMATCH while normalizing a scalar hook', () => {
    const profile = `[[ "seed:VALUE" =~ seed:(.*) ]]
PROMPT_COMMAND='printf "PROMPT_REMATCH:<%s>\\n" "\${BASH_REMATCH[1]-unset}"'
`
    const output = runInteractiveBash(profile, tempHome)

    expect(output.split('PROMPT_REMATCH:<VALUE>')).toHaveLength(4)
    expectLifecycle(output)
  })

  itWithBash('forwards a DEBUG trap replaced after startup', () => {
    const profile = [
      'trap \'printf "OLD_DEBUG:<%s>\\n" "$BASH_COMMAND"\' DEBUG',
      'PROMPT_COMMAND=\'printf "PROMPT_HOOK\\n"\''
    ].join('\n')
    const input = 'trap \'printf "NEW_DEBUG:<%s>\\n" "$BASH_COMMAND"\' DEBUG\ntrue\nexit 0\n'
    const output = runInteractiveBash(profile, tempHome, input)

    expect(output.split('OLD_DEBUG:<printf "PROMPT_HOOK\\n">')).toHaveLength(2)
    expect(output.split('NEW_DEBUG:<printf "PROMPT_HOOK\\n">')).toHaveLength(3)
    expectLifecycle(output, 0)
  })

  itWithBash.each([
    ['daemon', getDaemonBashShellReadyRcfileContent],
    ['local PTY', getBashShellReadyRcfileContent],
    ['legacy', () => getDaemonBashShellReadyRcfileContent().replaceAll(LEGACY_GATE, '0')]
  ])('keeps $_ as the last argument of the previous command (%s)', (_name, getRcfile) => {
    const input = [
      'mkdir "$HOME/made"',
      'cd "$_" && touch notes; echo "SAME_LINE:$_"',
      'false last; echo "STATUS:$? $_"',
      'echo "NEXT_LINE:$_ ${PWD##*/}"',
      'exit 0\n'
    ].join('\n')
    const output = runInteractiveBash("PROMPT_COMMAND='true hook'", tempHome, input, getRcfile())

    expect(output).toContain('SAME_LINE:notes\n')
    expect(output).toContain('STATUS:1 last\n')
    expect(output).toContain('NEXT_LINE:STATUS:1 last made\n')
  })

  itWithBash('does not recurse when a user trap installs Orca preexec', () => {
    const profile = [
      // Why: recursion then fails fast with a nesting error instead of exhausting the stack.
      'FUNCNEST=100',
      // Why: wait for Orca's preexec to exist; earlier, every rcfile command runs the system command-not-found handler.
      `trap 'declare -F __orca_osc133_preexec >/dev/null && trap '\\''__orca_osc133_preexec'\\'' DEBUG 2>/dev/null; printf "PRIVATE_TRAP\\n"' DEBUG`,
      'PROMPT_COMMAND=\'printf "HOOK_PRIVATE\\n"\''
    ].join('\n')
    const output = runInteractiveBash(profile, tempHome)

    expect(output).not.toContain('maximum function nesting level exceeded')
    expect(output).not.toContain('command not found')
    expect(output).not.toContain('Segmentation fault')
    expect(output).toContain('HOOK_PRIVATE')
    expectLifecycle(output)
  })

  // Why: macOS /bin/bash 3.2 also reverts DEBUG traps set inside functions.
  const legacyBashes = process.platform === 'darwin' ? ['bash', '/bin/bash'] : ['bash']
  const legacyBashProfiles = legacyBashes.flatMap((bash) =>
    ['', 'set -T'].map((profile) => [bash, profile])
  )
  itWithBash.each(legacyBashProfiles)(
    'brackets the local startup command after its echo (%s, profile `%s`)',
    (bash, profile) => {
      const startup = String.raw`printf '%s\n' "$ORCA_TEST_STARTUP_VALUE"; false`
      const output = runInteractiveBash(
        `${profile}\nPS1='ORCA_PS1> '\n`,
        tempHome,
        'true\nexit 0\n',
        getBashShellReadyRcfileContent(),
        bash,
        { [POSIX_SHELL_STARTUP_COMMAND_ENV]: startup, ORCA_TEST_STARTUP_VALUE: 'PROGRAM_OUTPUT' }
      )
      const echo = output.indexOf(startup)
      const start = output.indexOf('\x1b]133;C\x07')
      const paint = output.indexOf('PROGRAM_OUTPUT')
      const finish = output.indexOf('\x1b]133;D;1\x07')
      expect(echo).toBeGreaterThanOrEqual(0)
      expect(start).toBeGreaterThan(echo)
      expect(paint).toBeGreaterThan(start)
      expect(finish).toBeGreaterThan(paint)
      // Nothing left in the hook (e.g. a trailing statement under functrace) starts a command.
      expect(output.indexOf('\x1b]133;C\x07', finish)).toBeGreaterThan(
        output.indexOf('ORCA_PS1> ', finish)
      )
      // The next typed command keeps its own start: the hook closed the startup command itself.
      expect(output.match(LIFECYCLE_MARKER)).toEqual([
        '\x1b]133;A\x07',
        '\x1b]133;C\x07',
        '\x1b]133;D;1\x07',
        '\x1b]133;C\x07',
        '\x1b]133;D;0\x07',
        '\x1b]133;A\x07',
        '\x1b]133;C\x07'
      ])
    }
  )
})
