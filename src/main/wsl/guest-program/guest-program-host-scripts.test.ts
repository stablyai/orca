import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { guestHelpersInstallScript } from './guest-program-host-scripts'

const homes: string[] = []
afterEach(() => homes.splice(0).forEach((home) => rmSync(home, { recursive: true, force: true })))

const NAME = 'orca-guest-helpers'
const program = Buffer.from(
  '#!/bin/sh\necho ran >> "$HOME/ran"\necho "1.2.3 linux-x64-glibc"\n'.padEnd(4096, '#')
)
const sha256 = createHash('sha256').update(program).digest('hex')

function install(stdin: Buffer) {
  const home = mkdtempSync(join(tmpdir(), "guest hö'me $x "))
  homes.push(home)
  const { status } = spawnSync(
    'sh',
    [
      '-c',
      guestHelpersInstallScript({
        homeDir: '.orca-wsl/guest-helpers',
        file: {
          appVersion: '1.2.3',
          packedBytes: 1,
          unpackedBytes: program.length,
          unpackedSha256: sha256,
          path: ''
        },
        token: 'aa'
      })
    ],
    { input: stdin, env: { ...process.env, HOME: home } }
  )
  return {
    status,
    files: readdirSync(join(home, '.orca-wsl/guest-helpers')),
    ran: existsSync(join(home, 'ran')) && readFileSync(join(home, 'ran'), 'utf8')
  }
}

describe.skipIf(process.platform === 'win32')('guest helpers install script', () => {
  it('installs the program that matches its checksum', () => {
    expect(install(gzipSync(program))).toEqual({
      status: 0,
      files: [`${NAME}-${sha256.slice(0, 16)}`],
      ran: 'ran\n'
    })
  })

  it.each([
    ['other bytes', gzipSync(Buffer.concat([program, Buffer.from('#')])), 66],
    ['a cut stream', gzipSync(program).subarray(0, 60), 68]
  ])('never runs or keeps %s', (_case, stdin, status) => {
    expect(install(stdin)).toEqual({ status, files: [], ran: false })
  })
})
