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
const START_BEFORE_PROMPT = new RegExp(
  `${String.fromCharCode(27)}]133;A${String.fromCharCode(7)}(?:(?!ORCA_PS1> )[\\s\\S])*${String.fromCharCode(27)}]133;C`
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
  writeFileSync(join(tempHome, '.bash_profile'), profile)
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

describe.skipIf(process.platform === 'win32')('daemon bash PROMPT_COMMAND composition', () => {
  let tempHome: string

  beforeEach(() => {
    tempHome = mkdtempSync(join(tmpdir(), 'bash-prompt-command-'))
  })

  afterEach(() => {
    rmSync(tempHome, { recursive: true, force: true })
  })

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

  itWithBash('preserves DEBUG visibility for inherited prompt commands without functrace', () => {
    const profile = [
      'trap \'printf "PROMPT_DEBUG:<%s>\\n" "$BASH_COMMAND"\' DEBUG',
      'PROMPT_COMMAND=\'printf "PROMPT_HOOK\\n"\''
    ].join('\n')
    const output = runInteractiveBash(profile, tempHome)

    expect(output.split('PROMPT_DEBUG:<printf "PROMPT_HOOK\\n">')).toHaveLength(4)
    expect(output).not.toContain('PROMPT_DEBUG:<(( __orca_exit_code == 0 ))>')
    expect(output).not.toContain('PROMPT_DEBUG:<__orca_restore_prompt_status')
    expect(output).not.toContain('PROMPT_DEBUG:<eval "$__orca_prompt_part">')
    expectLifecycle(output)
  })

  itWithBash('does not emit command lifecycle for an empty prompt', () => {
    const profile = [
      'trap \'printf "PROMPT_DEBUG:<%s>\\n" "$BASH_COMMAND"\' DEBUG',
      'PROMPT_COMMAND=\'printf "PROMPT_HOOK\\n"\''
    ].join('\n')
    const output = runInteractiveBash(profile, tempHome, '\ntrue\nfalse\nexit 0\n')

    expect(output.match(LIFECYCLE_MARKER)).toEqual([
      '\x1b]133;A\x07',
      '\x1b]133;A\x07',
      '\x1b]133;C\x07',
      '\x1b]133;D;0\x07',
      '\x1b]133;A\x07',
      '\x1b]133;C\x07',
      '\x1b]133;D;1\x07',
      '\x1b]133;A\x07',
      '\x1b]133;C\x07'
    ])
    expect(output).not.toContain('PROMPT_DEBUG:<__orca_prompt_status=')
    expect(output).not.toContain('PROMPT_DEBUG:<__orca_prompt_had_functrace="">')
    expect(output).not.toContain('PROMPT_DEBUG:<__orca_outer_debug_trap_spec=')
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

  itWithBash('does not resurrect a removed DEBUG trap with functrace enabled', () => {
    const profile = [
      'set -T',
      'trap \'printf "OLD_FT:<%s>\\n" "$BASH_COMMAND"\' DEBUG',
      'PROMPT_COMMAND=\'printf "HOOK_FT\\n"\''
    ].join('\n')
    const output = runInteractiveBash(profile, tempHome, 'trap - DEBUG\ntrue\nexit 0\n')

    expect(output.split('OLD_FT:<printf "HOOK_FT\\n">')).toHaveLength(2)
    expect(output).not.toContain('OLD_FT:<true>')
    expectLifecycle(output, 0)
  })

  itWithBash.each([
    ['daemon', getDaemonBashShellReadyRcfileContent],
    ['local PTY', getBashShellReadyRcfileContent]
  ])('starts each command once, after its prompt, under functrace (%s)', (_name, getRcfile) => {
    // Why: functrace runs DEBUG in Orca's trap helpers and in prompt $(...) subshells.
    const profile = ['set -T', "PS0='$(:)'", "PS1='$(:)ORCA_PS1> '"].join('\n')
    const input = "trap ':' DEBUG\nfalse\nexit 0\n"
    const output = runInteractiveBash(profile, tempHome, input, getRcfile())

    expect(output).toContain('ORCA_PS1> ')
    expect(output).not.toMatch(START_BEFORE_PROMPT)
    expectLifecycle(output)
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

  itWithBash('does not treat a DEBUG trap query as a mutation', () => {
    const profile = [
      'trap \'trap -p DEBUG >/dev/null; printf "QUERY:<%s>\\n" "$BASH_COMMAND"\' DEBUG',
      'PROMPT_COMMAND=\'printf "HOOK_QUERY\\n"\''
    ].join('\n')
    const output = runInteractiveBash(profile, tempHome)

    expect(output).toContain('QUERY:<true>')
    expect(output).toContain('QUERY:<false>')
    expectLifecycle(output)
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

  itWithBash('hides legacy dispatcher commands from a chained DEBUG trap', () => {
    const profile = [
      '__bp_preexec() { [[ -n "${__bp_armed:-}" ]] || return; __bp_armed=""; printf \'PROMPT_PREEXEC:<%s>\\n\' "$BASH_COMMAND"; }',
      "trap '__bp_preexec' DEBUG",
      '__bp_arm() { __bp_armed=1; }',
      'PROMPT_COMMAND=__bp_arm'
    ].join('\n')
    const output = runInteractiveBash(
      profile,
      tempHome,
      'echo __orca_osc133_probe\nfalse\nexit 0\n'
    )
    const commands = [...output.matchAll(/PROMPT_PREEXEC:<([^>]+)>/g)].map((match) => match[1])

    expect(commands).toEqual(['echo __orca_osc133_probe', 'false', 'exit 0'])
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
  // Why: /bin/bash 3.2 leaves FUNCNAME[1] naming the hook after an interrupt aborts it.
  itWithBash.each(legacyBashProfiles)(
    'marks commands typed after an interrupted startup command (%s, profile `%s`)',
    (bash, profile) => {
      const output = runInteractiveBash(
        `${profile}\n`,
        tempHome,
        'true\nfalse\nexit 0\n',
        getBashShellReadyRcfileContent(),
        bash,
        { [POSIX_SHELL_STARTUP_COMMAND_ENV]: 'kill -INT $$' }
      )
      const lifecycle = output.match(LIFECYCLE_MARKER) ?? []
      expect(lifecycle.slice(0, 2)).toEqual(['\x1b]133;A\x07', '\x1b]133;C\x07'])
      // An interrupted command's status: 1 on bash 3.2, 130 on bash 5.
      expect(['\x1b]133;D;1\x07', '\x1b]133;D;130\x07']).toContain(lifecycle[2])
      expect(lifecycle.slice(3)).toEqual([
        '\x1b]133;A\x07',
        '\x1b]133;C\x07',
        '\x1b]133;D;0\x07',
        '\x1b]133;A\x07',
        '\x1b]133;C\x07',
        '\x1b]133;D;1\x07',
        '\x1b]133;A\x07',
        '\x1b]133;C\x07'
      ])
    }
  )
  // bash-preexec 0.5/0.6 (Atuin's hooks) defer install to a PROMPT_COMMAND string that runs `trap - DEBUG`.
  const bashPreexecStub = [
    '__bp_inside_precmd=0 __bp_inside_preexec=0 __bp_preexec_interactive_mode=""',
    '__bp_precmd_invoke_cmd() { (( __bp_inside_precmd > 0 )) && return; local __bp_inside_precmd=1; printf "BP_PRECMD\\n"; }',
    '__bp_interactive_mode() { __bp_preexec_interactive_mode=on; }',
    '__bp_preexec_invoke_exec() {',
    '  (( __bp_inside_preexec > 0 )) && return',
    '  local __bp_inside_preexec=1',
    '  [[ -n "$__bp_preexec_interactive_mode" ]] || return',
    '  __bp_preexec_interactive_mode=""',
    '  printf "BP_PREEXEC:<%s>\\n" "$BASH_COMMAND"',
    '}',
    '__bp_install() {',
    '  printf "BP_INSTALL\\n"',
    '  [[ "${PROMPT_COMMAND[*]:-}" == *__bp_precmd_invoke_cmd* ]] && return 1',
    "  trap '__bp_preexec_invoke_exec' DEBUG",
    '  PROMPT_COMMAND="__bp_precmd_invoke_cmd"$\'\\n\'"${PROMPT_COMMAND//"$__bp_install_string"/:}"$\'\\n__bp_interactive_mode\'',
    '  __bp_precmd_invoke_cmd',
    '  __bp_interactive_mode',
    '}',
    '__bp_install_string=$\'__bp_trap_string="$(trap -p DEBUG)"\\ntrap - DEBUG\\n__bp_install\'',
    'PROMPT_COMMAND="$__bp_install_string"'
  ].join('\n')
  itWithBash.each(
    [['array', 'bash'], ...legacyBashes.map((bash) => ['legacy', bash])].flatMap(
      ([dispatch, bash]) => ['', 'set -u'].map((profileOptions) => [dispatch, bash, profileOptions])
    )
  )(
    'finishes a pending bash-preexec install (%s dispatch, %s, profile `%s`)',
    (dispatch, bash, profileOptions) => {
      const rcfile = getDaemonBashShellReadyRcfileContent()
      const output = runInteractiveBash(
        `${profileOptions}\n${bashPreexecStub}`,
        tempHome,
        'true\nfalse\nexit 0\n',
        dispatch === 'legacy' ? rcfile.replaceAll(LEGACY_GATE, '0') : rcfile,
        bash
      )
      const commands = [...output.matchAll(/BP_PREEXEC:<([^>]+)>/g)].map((match) => match[1])

      expect(commands).toEqual(['true', 'false', 'exit 0'])
      expect(output.match(/BP_PRECMD/g)).toHaveLength(3)
      expectLifecycle(output)
    }
  )

  // Why: under function tracing Orca's chained DEBUG trap would fire preexec during prompt hooks.
  itWithBash.each(['__bp_enable_subshells=1', 'set -o functrace', 'shopt -s extdebug'])(
    'leaves the bash-preexec install to the first prompt after `%s`',
    (tracing) => {
      const output = runInteractiveBash(`${tracing}\n${bashPreexecStub}`, tempHome)
      const promptIndex = output.indexOf('\x1b]133;A\x07')

      expect(promptIndex).toBeGreaterThan(-1)
      expect(output.indexOf('BP_INSTALL')).toBeGreaterThan(promptIndex)
    }
  )

  // Why: an early install before bash 5.1 makes preexec report later PROMPT_COMMAND elements as commands.
  itWithBash.each(legacyBashes)(
    'leaves the bash-preexec install to the first prompt for a multi-element legacy PROMPT_COMMAND (%s)',
    (bash) => {
      const output = runInteractiveBash(
        `${bashPreexecStub}\nPROMPT_COMMAND[1]='printf "USER_PROMPT\\n"'`,
        tempHome,
        'true\nfalse\nexit 0\n',
        getDaemonBashShellReadyRcfileContent().replaceAll(LEGACY_GATE, '0'),
        bash
      )
      const promptIndex = output.indexOf('\x1b]133;A\x07')

      expect(promptIndex).toBeGreaterThan(-1)
      expect(output.indexOf('BP_INSTALL')).toBeGreaterThan(promptIndex)
    }
  )

  itWithBash.each(
    legacyBashes.flatMap((bash) => [
      ['trap - DEBUG', bash],
      ["trap ':' DEBUG", bash]
    ])
  )(
    'starts the next command after its prompt when `%s` runs at a legacy prompt (%s)',
    (trapChange, bash) => {
      // Why: force the bash <= 5.0 scalar PROMPT_COMMAND dispatch on any bash.
      const rcfile = getDaemonBashShellReadyRcfileContent()
      expect(rcfile).toContain(LEGACY_GATE)
      const legacyRcfile = rcfile.replaceAll(LEGACY_GATE, '0')
      const output = runInteractiveBash(
        "PS1='ORCA_PS1> '",
        tempHome,
        `${trapChange}\ntrue\nexit 0\n`,
        legacyRcfile,
        bash
      )

      expect(output).toContain('ORCA_PS1> ')
      expect(output).not.toMatch(START_BEFORE_PROMPT)
      expectLifecycle(output, 0)
    }
  )

  itWithBash.each([
    ['status capture', '__orca_prompt_status=$?'],
    ['trap capture', '__orca_outer_debug_trap_spec="$(trap -p DEBUG)"'],
    ['trap re-arm', 'trap "__orca_osc133_preexec" DEBUG']
  ])('does not suppress lifecycle for an exact foreground %s', (_name, command) => {
    const output = runInteractiveBash('', tempHome, `${command}\nfalse\nexit 0\n`)

    expectLifecycle(output)
  })
})
