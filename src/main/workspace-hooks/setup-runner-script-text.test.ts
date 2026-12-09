import { describe, expect, it } from 'vitest'
import { buildWindowsRunnerScript } from './setup-runner-script-text'

const HEADER = '@echo off\r\nsetlocal EnableExtensions DisableDelayedExpansion\r\n'
const CHECK = 'if errorlevel 1 exit /b %errorlevel%'

function runner(...lines: string[]): string {
  return `${HEADER}${lines.map((line) => `${line}\r\n`).join('')}`
}

describe('buildWindowsRunnerScript', () => {
  it.each([
    ['a plain command', 'npm install', ['call npm install', CHECK]],
    ['a command that starts like a statement', 'iffy.exe --fast', ['call iffy.exe --fast', CHECK]],
    ['a command with an unbalanced paren', 'echo done :)', ['call echo done :)', CHECK]],
    [
      'if',
      'if not exist .env copy .env.example .env',
      ['if not exist .env copy .env.example .env', CHECK]
    ],
    [
      'IF in capitals behind an @',
      '@IF EXIST a.txt del a.txt',
      ['@IF EXIST a.txt del a.txt', CHECK]
    ],
    ['for', 'for %%f in (a b) do echo %%f', ['for %%f in (a b) do echo %%f', CHECK]],
    ['a :: comment', ':: install deps', [':: install deps', CHECK]],
    ['a label', ':install', [':install', CHECK]],
    ['rem', 'REM install deps', ['REM install deps', CHECK]],
    ['goto', 'goto :eof', ['goto :eof', CHECK]],
    ['a parenthesized group', '(echo a & echo b) > out.txt', ['(echo a & echo b) > out.txt', CHECK]]
  ])('runs %s as written or behind call', (_name, line, expected) => {
    expect(buildWindowsRunnerScript(line)).toBe(runner(...expected))
  })

  it('keeps a multi-line block whole and checks the error level once after it', () => {
    const script = [
      'if not exist node_modules (',
      '  echo installing',
      '  npm install',
      ') else (',
      '  echo skipped',
      ')',
      'npm run build'
    ].join('\n')

    expect(buildWindowsRunnerScript(script)).toBe(
      runner(
        'if not exist node_modules (',
        'call echo installing',
        'call npm install',
        ') else (',
        'call echo skipped',
        ')',
        CHECK,
        'call npm run build',
        CHECK
      )
    )
  })

  it.each([
    ['quoted', 'if exist a.txt (echo "(" )'],
    ['escaped', 'if exist a.txt (echo ^( )'],
    ['commented', 'rem if exist a.txt ('],
    ['double-colon commented', ':: if exist a.txt (']
  ])('does not open a block for a %s paren', (_name, line) => {
    expect(buildWindowsRunnerScript(`${line}\nnpm install`)).toBe(
      runner(line, CHECK, 'call npm install', CHECK)
    )
  })

  it('keeps blank lines and still refuses a POSIX script', () => {
    expect(buildWindowsRunnerScript('if exist a (\n\n)\n')).toBe(
      runner('if exist a (', '', ')', CHECK, '')
    )
    expect(buildWindowsRunnerScript('#!/bin/bash\nif true')).toContain('exit /b 1')
  })
})
