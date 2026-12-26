import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cmdShimArguments, cmdShimmedCommand } from './windows-cmd-shim-command'

const ARGS = [
  '{"url":"https://x/?a=1&echo injected>marker&b=2"}',
  '{"q":"a|b (c) <d>","r":"^","u":"a%20b"}',
  '5" & up',
  'e&f %OS%',
  'C:\\dir\\" & x',
  'tail\\ a\\',
  '',
  '100%^&|'
]

describe('cmdShimArguments', () => {
  it('escapes a special character only where cmd reads it outside quotes', () => {
    expect(
      cmdShimArguments(['a&b', 'c & d', '{"k":"x&y"}&calc', '5" & up', 'e&f', '6" (x) "'])
    ).toEqual(['a^^^&b', 'c & d', '{"k":"x^^^&y"}&calc', '5" ^^^& up', 'e&f', '6" (x) "'])
  })
})

describe.skipIf(process.platform !== 'win32')('cmdShimmedCommand on Windows', () => {
  let root: string
  let env: { PATH: string }
  const echo = (): string => join(root, 'echo.cjs')

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-cmd-shim-'))
    env = { PATH: `${join(root, 'first')};${join(root, 'second')};${process.env.PATH}` }
    mkdirSync(join(root, 'first'))
    mkdirSync(join(root, 'second'))
    writeFileSync(echo(), 'console.log(JSON.stringify(process.argv.slice(2)))')
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const writeBatchShim = (folder: string): void =>
    writeFileSync(join(root, folder, 'pnpm.cmd'), `@ECHO off\r\n"${process.execPath}" %*\r\n`)

  async function received(): Promise<unknown> {
    const shimmed = await cmdShimmedCommand({ command: 'pnpm', args: [echo(), ...ARGS], env })
    const result = spawnSync(shimmed.command, shimmed.args, {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, ...env }
    })
    return JSON.parse(result.stdout)
  }

  it('hands a batch shim ahead of an .exe the exact arguments and runs nothing else', async () => {
    writeBatchShim('first')
    copyFileSync(process.execPath, join(root, 'second', 'pnpm.exe'))

    expect(await received()).toEqual(ARGS)
    expect(existsSync(join(root, 'marker'))).toBe(false)
  })

  it('hands an .exe ahead of a batch shim the exact arguments', async () => {
    copyFileSync(process.execPath, join(root, 'first', 'pnpm.exe'))
    writeBatchShim('second')

    expect(await received()).toEqual(ARGS)
  })
})
