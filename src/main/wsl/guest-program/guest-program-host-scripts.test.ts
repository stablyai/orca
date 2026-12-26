import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import {
  endGuestHistoryTaskScript,
  guestHelpersInstallScript,
  guestHistoryTaskScript
} from './guest-program-host-scripts'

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

// Two runs that move the same conversations at once could lose one.
describe.skipIf(process.platform !== 'linux')('claim of a history run', () => {
  function historyRun(taskScript: string) {
    const home = mkdtempSync(join(tmpdir(), 'guest-run-'))
    homes.push(home)
    const folder = join(home, '.orca-wsl/guest-helpers')
    mkdirSync(folder, { recursive: true })
    // A shell stands in for the program: it runs the file that is named like the task.
    copyFileSync('/bin/sh', join(folder, `${NAME}-${sha256.slice(0, 16)}`))
    writeFileSync(join(home, 'codex-history'), taskScript)
    const run = {
      homeDir: '.orca-wsl/guest-helpers',
      file: {
        appVersion: '1.2.3',
        packedBytes: 1,
        unpackedBytes: 1,
        unpackedSha256: sha256,
        path: ''
      },
      task: 'codex-history' as const,
      token: 'aa-bb'
    }
    const options = { cwd: home, env: { ...process.env, HOME: home } }
    return {
      start: () => spawn('sh', ['-c', guestHistoryTaskScript(run), 'sh', 'share'], options),
      end: () => spawnSync('sh', ['-c', endGuestHistoryTaskScript(run)], options).status,
      ran: () => existsSync(join(home, 'ran')),
      claim: join(folder, '.run.aa-bb'),
      startOther: () =>
        spawnSync('sh', ['-c', guestHistoryTaskScript({ ...run, token: 'cc-dd' })], {
          ...options,
          input: ''
        })
    }
  }

  it('keeps a run that starts after its end from doing anything', async () => {
    const run = historyRun('touch ran')
    expect(run.end()).toBe(0)
    const code = await new Promise((resolve) => run.start().once('close', resolve))
    expect(code).toBe(71)
    expect(run.ran()).toBe(false)
  })

  it.each([
    ['began', 'ln -s 1 "$ORCA_GUEST_RUN_CLAIM.began"; ', 3],
    ['never began', '', 0]
  ])('ends a run whose own code %s', async (_case, mark, status) => {
    const child = historyRun(`${mark}echo up; while :; do sleep 0.05; done`)
    const started = child.start()
    const closed = new Promise((resolve) =>
      started.once('exit', (_code, signal) => resolve(signal))
    )
    await new Promise<void>((resolve) =>
      started.stdout.on('data', (chunk) => String(chunk).includes('up') && resolve())
    )
    expect(child.end()).toBe(status)
    expect(await closed).toBe('SIGKILL')
  })

  const makeOld = (claim: string) =>
    spawnSync('touch', ['-h', '-d', '3 days ago', claim, `${claim}.began`])

  it('keeps the old claim of a run that is still alive', async () => {
    const child = historyRun(
      'if mkdir first; then ln -s 1 "$ORCA_GUEST_RUN_CLAIM.began"; echo up; while :; do sleep 0.05; done; fi'
    )
    const started = child.start()
    const closed = new Promise((resolve) => started.once('exit', resolve))
    await new Promise<void>((resolve) =>
      started.stdout.on('data', (chunk) => String(chunk).includes('up') && resolve())
    )
    makeOld(child.claim)
    child.startOther()
    expect(child.end()).toBe(3)
    await closed
  })

  it.each([
    ['ended', false],
    ['ended, with its pid in use again', true]
  ])('removes the old claim of a run that %s', (_case, isReused) => {
    const child = historyRun('true')
    const other = isReused ? spawn('sleep', ['30']) : null
    symlinkSync(String(other?.pid ?? spawnSync('true').pid), child.claim)
    symlinkSync('1', `${child.claim}.began`)
    makeOld(child.claim)
    child.startOther()
    other?.kill()
    expect(() => readlinkSync(child.claim)).toThrow()
    expect(() => readlinkSync(`${child.claim}.began`)).toThrow()
  })
})
