import { describe, expect, it } from 'vitest'
import { buildWindowsRunnerScript } from './setup-runner-script-text'

const HEADER =
  '@echo off\r\nsetlocal EnableExtensions DisableDelayedExpansion\r\n' +
  'call :orca_setup_script\r\nexit /b %errorlevel%\r\n:orca_setup_script\r\n'
const CHECK = 'if errorlevel 1 exit /b'

function runnerBody(script: string): string[] {
  const runner = buildWindowsRunnerScript(script)
  expect(runner.startsWith(HEADER)).toBe(true)
  return runner.slice(HEADER.length).split('\r\n').slice(0, -1)
}

describe('buildWindowsRunnerScript', () => {
  // Each script was run through cmd /d /c runner.cmd on Windows; the PR records the output.
  it.each([
    ['plain commands', 'echo one\necho two', ['call echo one', CHECK, 'call echo two', CHECK]],
    [
      'if exist with a command',
      'if exist marker.txt echo found\nif exist nope.txt echo bad\necho after',
      [
        'if exist marker.txt call echo found',
        CHECK,
        'if exist nope.txt call echo bad',
        CHECK,
        'call echo after',
        CHECK
      ]
    ],
    [
      'if running an npm shim, then more lines',
      'if 1==1 npm install\necho after',
      ['if 1==1 call npm install', CHECK, 'call echo after', CHECK]
    ],
    [
      'if running npm --version, then more lines',
      'if 1==1 npm --version\necho after',
      ['if 1==1 call npm --version', CHECK, 'call echo after', CHECK]
    ],
    [
      'a one-line for',
      'for %%f in (a b c) do echo %%f\necho after',
      ['for %%f in (a b c) do call echo %%f', CHECK, 'call echo after', CHECK]
    ],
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
      'an if/else block',
      'if exist nope.txt (\n  npm ci\n) else (\n  npm install\n)\necho after',
      [
        'if exist nope.txt (',
        'call npm ci',
        CHECK,
        ') else (',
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
      'exit /b 1 in a guard block',
      'if not exist .env (\n  echo missing .env\n  exit /b 1\n)\necho not-here',
      [
        'if not exist .env (',
        'call echo missing .env',
        CHECK,
        'call exit /b 1',
        CHECK,
        ')',
        CHECK,
        'call echo not-here',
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
      'a ^ continuation',
      'echo one ^\ntwo\necho after',
      ['call echo one ^two', CHECK, 'call echo after', CHECK]
    ],
    [
      'a failing command mid-script',
      'echo one\nnpm fail\necho not-here',
      ['call echo one', CHECK, 'call npm fail', CHECK, 'call echo not-here', CHECK]
    ],
    [
      'a failing command in a block',
      'if 1==1 (\n  npm fail\n  echo not-here\n)\necho not-here-either',
      [
        'if 1==1 (',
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
    ['a final exit code', 'echo one\nexit /b 3', ['call echo one', CHECK, 'call exit /b 3', CHECK]],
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
        'call npm fail || exit /b 7',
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
      'a || fallback block that starts with echo',
      'npm ci || (\n  echo retrying\n  npm install\n)\necho after',
      [
        'call npm ci || (',
        'call echo retrying',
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
      'a failing || fallback after a :: comment',
      'npm ci || (\n  :: retry\n  npm fail\n)\necho not-here',
      [
        'call npm ci || (',
        ':: retry',
        'call npm fail',
        CHECK,
        ')',
        CHECK,
        'call echo not-here',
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
      'a ^ on the last line',
      'echo one\necho two ^',
      ['call echo one', CHECK, 'call echo two ', CHECK]
    ],
    [
      'set, cd and goto :eof',
      'set FOO=bar\nif not defined BAZ set BAZ=qux\ncd ..\necho %FOO% %BAZ%\ngoto :eof\necho not-here',
      [
        'call set FOO=bar',
        CHECK,
        'if not defined BAZ call set BAZ=qux',
        CHECK,
        'call cd ..',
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
      ['call echo "q ^', CHECK, 'call echo after', CHECK]
    ],
    [
      'a false if inside a || fallback block',
      'npm ci || (\n  if exist nope.txt del nope.txt\n  npm install\n)\necho after',
      [
        'call npm ci || (',
        'if exist nope.txt call del nope.txt',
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
      'set /a 1/0',
      'set /a 1/0\necho not-here',
      ['call set /a 1/0', CHECK, 'call echo not-here', CHECK]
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
    ['iffy.exe "a b"', ['call iffy.exe "a b"', CHECK]],
    ['echo a ^^\necho b', ['call echo a ^^', CHECK, 'call echo b', CHECK]],
    ['(\n) else for x ) else for y', ['(', ') else for x ) else for y', CHECK]]
  ])('calls each command in %j', (script, expected) => {
    expect(runnerBody(script)).toEqual(expected)
  })

  it('refuses a POSIX script before running any line', () => {
    expect(buildWindowsRunnerScript('#!/bin/bash\nif true')).toMatch(
      /^@echo off\r\n.*\r\nexit \/b 1\r\n$/s
    )
  })
})
