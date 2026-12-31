import { spawnSync } from 'node:child_process'
import { assert, describe, expect, it } from 'vitest'
import { inspectCopilotSetupStepsConfig } from '#shared/workspace-setup/setup-script-import-copilot-setup-steps'
import { inspectSetupScriptImportCandidates } from '#shared/workspace-setup/setup-script-imports'
import { buildPosixRunnerScript, buildWindowsRunnerScript } from './setup-runner-script-text'

const HEADER =
  '@echo off\r\nsetlocal EnableExtensions DisableDelayedExpansion\r\n' +
  'if not defined ORCA_MSYS_RESTORE goto :orca_msys_restored\r\n' +
  'set "MSYS_NO_PATHCONV=%ORCA_ORIG_MSYS_NO_PATHCONV%"\r\n' +
  'set "MSYS2_ARG_CONV_EXCL=%ORCA_ORIG_MSYS2_ARG_CONV_EXCL%"\r\n' +
  'set "ORCA_MSYS_RESTORE="\r\n' +
  'set "ORCA_ORIG_MSYS_NO_PATHCONV="\r\n' +
  'set "ORCA_ORIG_MSYS2_ARG_CONV_EXCL="\r\n' +
  ':orca_msys_restored\r\n' +
  'call :orca_setup_script\r\nexit /b %errorlevel%\r\n:orca_setup_script\r\n'
const CHECK = 'if errorlevel 1 (exit /b) else if not errorlevel 0 exit /b'

function runnerBody(script: string): string[] {
  const escapeVariables = 'set ",orca_caret=^x"\r\nset ",orca_percent=%%"\r\n'
  const text = buildWindowsRunnerScript(script)
  const runner = text.replace(escapeVariables, '')
  expect(text.includes(escapeVariables)).toBe(runner.includes('%%,orca_'))
  expect(runner.startsWith(HEADER)).toBe(true)
  return runner.slice(HEADER.length).split('\r\n').slice(0, -1)
}

describe('buildWindowsRunnerScript', () => {
  it.each([
    ['plain commands', 'echo one\necho two', ['call echo one', CHECK, 'call echo two', CHECK]],
    [
      'a one-line for running a shim',
      'for %%f in (a b) do npm run %%f\necho after',
      ['for %%f in (a b) do call npm run %%f', CHECK, 'call echo after', CHECK]
    ],
    [
      ':: and rem comments',
      ':: install deps\nrem also a comment\nREM ( not a block\necho after',
      [':: install deps', 'rem also a comment', 'REM ( not a block', 'call echo after', CHECK]
    ],
    [
      'a label and goto',
      'goto skip\necho skipped\n:skip\necho after',
      ['goto skip', CHECK, 'call echo skipped', CHECK, ':skip', 'call echo after', CHECK]
    ],
    [
      'an if block',
      'if not exist node_modules (\n  echo installing\n  npm install\n)\necho after',
      [
        'if not exist node_modules (',
        'call echo installing',
        CHECK,
        'call npm install',
        CHECK,
        ')',
        CHECK,
        'call echo after',
        CHECK
      ]
    ],
    [
      'exit /b 1 in a nested block',
      'if 1==1 (\n  if 1==1 (\n    echo inner\n    exit /b 1\n  )\n  echo not-here\n)\necho not-here-either',
      [
        'if 1==1 (',
        'if 1==1 (',
        'call echo inner',
        CHECK,
        'call exit /b 1',
        CHECK,
        ')',
        CHECK,
        'call echo not-here',
        CHECK,
        ')',
        CHECK,
        'call echo not-here-either',
        CHECK
      ]
    ],
    [
      'a || fallback block that starts with rem',
      'npm ci || (\n  rem retry with a fresh install\n  npm install\n)\necho after',
      [
        'call npm ci || (',
        'rem retry with a fresh install',
        'call npm install',
        CHECK,
        ')',
        CHECK,
        'call echo after',
        CHECK
      ]
    ],
    [
      'a failing command in a for block',
      'for %%f in (a b c) do (\n  echo %%f\n  if %%f==b npm fail\n)\necho not-here',
      [
        'for %%f in (a b c) do (',
        'call echo %%f',
        CHECK,
        'if %%f==b call npm fail',
        CHECK,
        ')',
        CHECK,
        'call echo not-here',
        CHECK
      ]
    ],
    [
      'the issue script',
      'if not exist .env copy .env.example .env\ntype .env',
      ['if not exist .env call copy .env.example .env', CHECK, 'call type .env', CHECK]
    ],
    [
      'cmd || goto handler',
      'npm fail || goto handle\necho not-here\n:handle\necho handled',
      [
        'call npm fail || goto handle',
        CHECK,
        'call echo not-here',
        CHECK,
        ':handle',
        'call echo handled',
        CHECK
      ]
    ],
    [
      '|| exit /b 7 in a for block',
      'for %%f in (a) do (\n  npm fail || exit /b 7\n  echo not-here\n)\necho not-here-either',
      [
        'for %%f in (a) do (',
        'call npm fail || call exit /b 7',
        CHECK,
        'call echo not-here',
        CHECK,
        ')',
        CHECK,
        'call echo not-here-either',
        CHECK
      ]
    ],
    [
      '^ continuations of shim arguments',
      'npm install ^\n  --force\nnpm fail ^\n  now\necho not-here',
      [
        'call npm install ^  --force',
        CHECK,
        'call npm fail ^  now',
        CHECK,
        'call echo not-here',
        CHECK
      ]
    ],
    [
      'an if continued onto the next line',
      'if 1==1 ^\nnpm install\necho after',
      ['if 1==1 call ^npm install', CHECK, 'call echo after', CHECK]
    ],
    [
      'an if continued onto an if line',
      'if 1==1 ^\nif 1==1 npm install\necho after',
      ['if 1==1 ^if 1==1 call npm install', CHECK, 'call echo after', CHECK]
    ],
    [
      'an if continued onto a for line',
      'if 1==1 ^\nfor %%f in (a b) do npm run %%f\necho after',
      ['if 1==1 ^for %%f in (a b) do call npm run %%f', CHECK, 'call echo after', CHECK]
    ],
    [
      'rem and :: lines ending in ^',
      'rem note ^\necho not-swallowed\n:: note ^\necho also-not-swallowed\necho after',
      [
        'rem note ^',
        'call echo not-swallowed',
        CHECK,
        ':: note ^echo also-not-swallowed',
        'call echo after',
        CHECK
      ]
    ],
    [
      'a ^ before a trailing space',
      'npm fail ^ \necho not-here',
      ['call npm fail', CHECK, 'call echo not-here', CHECK]
    ],
    [
      'a ^ before a trailing tab',
      'npm fail ^\t\necho not-here',
      ['call npm fail', CHECK, 'call echo not-here', CHECK]
    ],
    [
      'a set with trailing blanks',
      'set NODE_ENV=production  \nnpm run build',
      ['set NODE_ENV=production', CHECK, 'call npm run build', CHECK]
    ],
    [
      'a || fallback opened with a same-line rem',
      'npm ci || (rem retry\n  npm install\n)\necho after',
      ['call npm ci || (rem retry', 'call npm install', CHECK, ')', CHECK, 'call echo after', CHECK]
    ],
    [
      'a ^ on the last line',
      'echo one\necho two ^',
      ['call echo one', CHECK, 'call echo two', CHECK]
    ],
    [
      'set, cd and goto :eof',
      'set FOO=bar\nif not defined BAZ set BAZ=qux\ncd ..\necho %FOO% %BAZ%\ngoto :eof\necho not-here',
      [
        'set FOO=bar',
        CHECK,
        'if not defined BAZ set BAZ=qux',
        CHECK,
        'cd ..',
        CHECK,
        'call echo %FOO% %BAZ%',
        CHECK,
        'goto :eof',
        CHECK,
        'call echo not-here',
        CHECK
      ]
    ],
    ['an empty script', '', ['']],
    [
      'a ^ inside quotes',
      'echo "q ^\necho after',
      ['call echo "q %%,orca_caret:x=%%', CHECK, 'call echo after', CHECK]
    ],
    [
      'a for set over several lines',
      'for %%p in (\n  a\n  b\n) do npm run %%p\necho after',
      ['for %%p in (', 'a', 'b', ') do call npm run %%p', CHECK, 'call echo after', CHECK]
    ],
    [
      'a for /f set over several lines',
      'for /f "delims=" %%v in (\n  \'echo v1\'\n) do set VER=%%v\necho ver=%VER%',
      [
        'for /f "delims=" %%v in (',
        "'echo v1'",
        ') do set VER=%%v',
        CHECK,
        'call echo ver=%VER%',
        CHECK
      ]
    ],
    [
      'a for set over several lines with a failing block',
      'for %%p in (\n  a\n  fail\n  b\n) do (\n  npm %%p\n)\necho not-here',
      [
        'for %%p in (',
        'a',
        'fail',
        'b',
        ') do (',
        'call npm %%p',
        CHECK,
        ')',
        CHECK,
        'call echo not-here',
        CHECK
      ]
    ],
    [
      'a for set that closes on its second line',
      'for %%p in (a\n  fail) do npm %%p\necho not-here',
      ['for %%p in (a', 'fail) do call npm %%p', CHECK, 'call echo not-here', CHECK]
    ],
    [
      'a command ending in ( that opens no block',
      'npm fail (\necho not-here',
      ['call npm fail (', CHECK, 'call echo not-here', CHECK]
    ],
    [
      'a failing && block',
      'npm install && (\n  echo ok\n  npm fail\n  echo not-here\n)\necho not-here-either',
      [
        'call npm install && (',
        'call echo ok',
        CHECK,
        'call npm fail',
        CHECK,
        'call echo not-here',
        CHECK,
        ')',
        CHECK,
        'call echo not-here-either',
        CHECK
      ]
    ],
    [
      'shims chained with &&, || and &',
      'npm install && npm run build\nnpm ci || npm install\nnpm install & npm run build',
      [
        'call npm install && call npm run build',
        CHECK,
        'call npm ci || call npm install',
        CHECK,
        'call npm install & call npm run build',
        CHECK
      ]
    ],
    [
      'a 2>&1 redirect and a pipe',
      'npm install 2>&1 && npm run build 2>&1\nnpm install | findstr npm',
      [
        'call npm install 2>&1 && call npm run build 2>&1',
        CHECK,
        'call npm install | findstr npm',
        CHECK
      ]
    ],
    [
      'an if with a || fallback block',
      'if 1==1 npm ci || (\n  echo fallback\n)\necho after',
      [
        'if 1==1 call npm ci || (',
        'call echo fallback',
        CHECK,
        ')',
        CHECK,
        'call echo after',
        CHECK
      ]
    ]
  ])('runs %s', (_name, script, expected) => {
    expect(runnerBody(script)).toEqual(expected)
  })

  it.each([
    ['if /i "%CI%" EQU "true" pnpm i', ['if /i "%CI%" EQU "true" call pnpm i', CHECK]],
    ['if "%A%"=="" npm ci', ['if "%A%"=="" call npm ci', CHECK]],
    ['if not a == b npm ci', ['if not a == b call npm ci', CHECK]],
    ['if errorlevel 1 goto:eof', ['if errorlevel 1 goto:eof', CHECK]],
    [
      'for /f "delims=" %%v in (\'node -v\') do if %%v==x npm ci',
      ['for /f "delims=" %%v in (\'node -v\') do if %%v==x call npm ci', CHECK]
    ],
    [
      'if defined CI (npm ci) else (npm install)',
      ['if defined CI (call npm ci) else (call npm install)', CHECK]
    ],
    [
      'if exist x (\n  echo (x\n) else (\n  rem )\n  npm i\n)\necho done :)',
      [
        'if exist x (',
        'call echo (x',
        CHECK,
        ') else (',
        'rem )',
        'call npm i',
        CHECK,
        ')',
        CHECK,
        'call echo done :)',
        CHECK
      ]
    ],
    ['@npm i\ncall npm ci', ['@call npm i', CHECK, 'call npm ci', CHECK]],
    [
      'pushd "100%% done" && set "BASE=%%home%%" && set/install.cmd',
      ['pushd "100%% done" && set "BASE=%%home%%" && call set/install.cmd', CHECK]
    ],
    [
      'CD /d "%TARGET%" && set /a X=13%%5 && cd/d',
      ['CD /d "%TARGET%" && set /a X=13%%5 && call cd/d', CHECK]
    ],
    [
      'set^foo.cmd && chdir"bar".cmd && pushd/test.cmd',
      ['call set^foo.cmd && call chdir"bar".cmd && call pushd/test.cmd', CHECK]
    ],
    ['iffy.exe "a b"', ['call iffy.exe "a b"', CHECK]],
    ['echo a ^^\necho b', ['call echo a ^^', CHECK, 'call echo b', CHECK]],
    [
      'npm i "a@^4.1" 100%% && for %%f in (b) do findstr "^K=" %%f',
      [
        'call npm i "a@%%,orca_caret:x=4.1%%" 100%%,orca_percent%% && for %%f in (b) do call findstr "%%,orca_caret:x=K=%%" %%f',
        CHECK
      ]
    ],
    [
      'if 1==1 (\n  for %%f in (a) do echo %%f\n  echo 100%%\n)',
      [
        'if 1==1 (',
        'for %%f in (a) do call echo %%f',
        CHECK,
        'call echo 100%%,orca_percent%%',
        CHECK,
        ')',
        CHECK
      ]
    ],
    [
      'echo "^a" > "o^1%%.txt" "b^"\nsort <r%%s.txt',
      [
        'call echo "%%,orca_caret:x=a%%" > "o^1%%.txt" "b%%,orca_caret:x=%%"',
        CHECK,
        'call sort <r%%s.txt',
        CHECK
      ]
    ],
    [
      'echo 50% & git log "HEAD^"\nif "%CI:~0,1%"=="t" git log "HEAD^"\nfor %%f in (a) do git log --format=%%H "%%f^"',
      [
        'call echo 50% & call git log "HEAD^"',
        CHECK,
        'if "%CI:~0,1%"=="t" call git log "HEAD^"',
        CHECK,
        'for %%f in (a) do call git log --format=%%H "%%f^"',
        CHECK
      ]
    ],
    [
      'if (%M%)==() for %%f in (a) do (\n  mkdir pkg-%%f\n)\ngit log "HEAD^"',
      [
        'if (%M%)==() for %%f in (a) do (',
        CHECK,
        'call mkdir pkg-%%f',
        CHECK,
        ')',
        CHECK,
        'call git log "HEAD%%,orca_caret:x=%%"',
        CHECK
      ]
    ],
    [
      'if (%M%)==(1) (echo a && echo "^b") else findstr "^K=" .env',
      ['if (%M%)==(1) (echo a && call echo "%%,orca_caret:x=b%%") else findstr "^K=" .env', CHECK]
    ],
    [
      'for %%f in (a) do (\n  if %%f==b (npm ci) 2>nul else (\n    npm i\n  )\n  mkdir %%f\n)',
      [
        'for %%f in (a) do (',
        'if %%f==b (call npm ci) 2>nul else (',
        CHECK,
        'call npm i',
        CHECK,
        ')',
        CHECK,
        'call mkdir %%f',
        CHECK,
        ')',
        CHECK
      ]
    ],
    ['(\n) else for x ) else for y', ['(', ') else for x ) else for y', CHECK]]
  ])('calls each command in %j', (script, expected) => {
    expect(runnerBody(script)).toEqual(expected)
  })

  it('stops on a negative exit code such as an NTSTATUS crash', () => {
    expect(runnerBody('node crash.js\necho after')).toEqual([
      'call node crash.js',
      'if errorlevel 1 (exit /b) else if not errorlevel 0 exit /b',
      'call echo after',
      'if errorlevel 1 (exit /b) else if not errorlevel 0 exit /b'
    ])
  })

  it('reads a non-ASCII script as UTF-8 and restores the caller code page', () => {
    expect(buildWindowsRunnerScript('cd "C:\\Users\\J\u00f6rg"')).toBe(
      '@echo off\r\nsetlocal EnableExtensions DisableDelayedExpansion\r\n' +
        'if not defined ORCA_MSYS_RESTORE goto :orca_msys_restored\r\n' +
        'set "MSYS_NO_PATHCONV=%ORCA_ORIG_MSYS_NO_PATHCONV%"\r\n' +
        'set "MSYS2_ARG_CONV_EXCL=%ORCA_ORIG_MSYS2_ARG_CONV_EXCL%"\r\n' +
        'set "ORCA_MSYS_RESTORE="\r\n' +
        'set "ORCA_ORIG_MSYS_NO_PATHCONV="\r\n' +
        'set "ORCA_ORIG_MSYS2_ARG_CONV_EXCL="\r\n' +
        ':orca_msys_restored\r\n' +
        'for /f "tokens=2 delims=:." %%c in (\'chcp\') do set /a orca_code_page=%%c\r\n' +
        'if defined orca_code_page chcp 65001 >nul\r\n' +
        'call :orca_setup_script\r\nchcp %orca_code_page% >nul & exit /b %errorlevel%\r\n' +
        ':orca_setup_script\r\ncd "C:\\Users\\J\u00f6rg"\r\n' +
        'if errorlevel 1 (exit /b) else if not errorlevel 0 exit /b\r\n'
    )
  })

  it('refuses a POSIX script before running any line', () => {
    expect(buildWindowsRunnerScript('#!/bin/bash\nif true')).toMatch(
      /^@echo off\r\n.*\r\nexit \/b 1\r\n$/s
    )
  })
})

describe.skipIf(process.platform === 'win32')('buildPosixRunnerScript', () => {
  it.each([
    ['#!/bin/bash -n', 'echo first\nexit 7 | cat\nexit 8', 8],
    ['#!/bin/bash -o noexec', 'echo first\nexit 7 | cat\nexit 8', 8],
    ['#!/bin/bash -t', 'echo first\nexit 7 | cat\nexit 8', 8],
    ['#!/bin/bash -o onecmd', 'echo first\nexit 7 | cat\nexit 8', 8],
    ['#!/bin/bash -eno pipefail', 'exit 7 | cat\nexit 8', 7],
    ['#!/usr/bin/env -S bash -Eeuo pipefail', 'exit 7 | cat\necho ready', 7],
    ['#!/bin/bash -nu', 'echo "$ORCA_UNSET_SHEBANG_TEST_VAR"\nexit 0', 1],
    ['#!/bin/bash -Eeu', 'echo "$ORCA_UNSET_SHEBANG_TEST_VAR"\nexit 0', 1],
    ['#!/bin/bash -euo noexec', 'echo "$ORCA_UNSET_SHEBANG_TEST_VAR"\nexit 0', 1],
    ['#!/bin/bash -uto onecmd', 'echo "$ORCA_UNSET_SHEBANG_TEST_VAR"\nexit 0', 1],
    ['#!/usr/bin/env python3 -u', 'echo "$ORCA_UNSET_SHEBANG_TEST_VAR"\nexit 0', 0],
    ['#!/usr/bin/env -S DEBUG=3 bash -euo pipefail', 'bash -c \'exit "$DEBUG"\' | cat', 3],
    ['#!/usr/bin/env -S A=${HOME};exit bash -u', '[ "$A" = "$HOME;exit" ] && exit 4', 4],
    ["#!/usr/bin/env -S A='${HOME}' bash -u", '[ "$A" = "\\${HOME}" ] && exit 5', 5]
  ])('replays safe shebang variables and options for %s', (shebang, body, expectedStatus) => {
    const runner = buildPosixRunnerScript(`${shebang}\n${body}`)
    expect(spawnSync('bash', ['-s'], { input: runner }).status).toBe(expectedStatus)
  })

  it('stops imported Copilot setup when a Bash step has a failed pipeline', async () => {
    const candidate = await inspectCopilotSetupStepsConfig(
      async () => `
defaults:
  run:
    shell: bash
jobs:
  copilot-setup-steps:
    steps:
      - shell: sh
        run: |
          false | cat
          echo sh-step-continued
      - run: |
          false | cat
          echo bash-step-continued
      - run: echo later-step-started
`
    )
    assert(candidate)
    const runner = buildPosixRunnerScript(candidate.setup)
    const { status, stdout } = spawnSync('bash', ['-s'], { input: runner, encoding: 'utf8' })

    expect(status).toBe(1)
    expect(stdout).toBe('sh-step-continued\n')
  })
})

describe('inspectSetupScriptImportCandidates', () => {
  it.each(['.cmux/cmux.json', 'cmux.json'])(
    'imports setup from a %s with comments and trailing commas',
    async (configPath) => {
      const config = `{
  // project actions
  "commands": [
    { "name": "Setup", "command": "make bootstrap # https://example.com/*,]*/" }, /* last */
  ],
}`
      const candidates = await inspectSetupScriptImportCandidates(async (path) =>
        path === configPath ? config : null
      )

      expect(candidates).toEqual([
        {
          provider: 'cmux',
          label: 'cmux',
          files: [configPath],
          setup: 'make bootstrap # https://example.com/*,]*/',
          unsupportedFields: []
        }
      ])
    }
  )
})
