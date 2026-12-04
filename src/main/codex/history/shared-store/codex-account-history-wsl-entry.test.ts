import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { spawnProcess } from '@orca/process-host'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'
import { readPosixProcessRow } from '../../../provider-process/provider-process-row-read'
import { WslCodexHistoryIndexerFence } from './wsl-codex-history-indexer-fence'

async function bundleGuest(home: string): Promise<string> {
  const bundled = join(home, 'history.cjs')
  await build({
    entryPoints: [join(import.meta.dirname, 'codex-account-history-wsl-entry.ts')],
    outfile: bundled,
    platform: 'node',
    target: 'node18',
    format: 'cjs',
    bundle: true
  })
  return bundled
}

it.skipIf(process.platform !== 'linux')(
  'will not exec an indexer for an unreaped owner',
  async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-history-zombie-owner-'))
    try {
      const bundled = await bundleGuest(home)
      const owner = await readPosixProcessRow(process.pid)
      if (!owner || owner === 'unverifiable') {
        throw new Error('Cannot identify the test owner')
      }
      const fixture = join(home, 'zombie.cjs')
      await mkdir(join(home, '.local', 'share', 'orca', 'codex-account-history'), {
        recursive: true
      })
      await writeFile(
        fixture,
        `const fs = require('node:fs/promises')
const readFile = fs.readFile
fs.readFile = async (...args) => {
  const value = await readFile(...args)
  if (args[0] !== '/proc/${process.pid}/stat') return value
  const state = value.lastIndexOf(') ') + 2
  return value.slice(0, state) + 'Z' + value.slice(state + 1)
}
`
      )
      const child = spawnProcess({
        program: process.execPath,
        args: [
          '--require',
          fixture,
          bundled,
          '--history-indexer',
          String(process.pid),
          owner.startedAt,
          'fixture-batch-token',
          'exit 0'
        ],
        env: { ...process.env, HOME: home },
        detached: true
      })
      const closed = once(child, 'close')
      let stderr = ''
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        stderr = (stderr + chunk.slice(-4096)).slice(-4096)
      })
      try {
        expect(await closed).toEqual([1, null])
        expect(stderr).toContain('WSL history indexer owner retired before execution')
      } finally {
        child.stdin.end()
      }
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  }
)

it.skipIf(process.platform !== 'linux')(
  'revokes leftover launch tokens on successor admission before delayed exec',
  async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-history-revoke-batch-'))
    try {
      const bundled = await bundleGuest(home)
      const stateDir = join(home, '.local', 'share', 'orca', 'codex-account-history')
      const ran = join(home, 'delayed-ran')
      await mkdir(stateDir, { recursive: true })
      const fence = new WslCodexHistoryIndexerFence(stateDir)
      let args: string[]
      try {
        ;({ args } = await fence.prepareLaunch(`printf ran > ${quotePosixShell(ran)}`))
        expect(fence.canPublish()).toBe(true)
      } finally {
        fence.close()
      }
      const child = spawnProcess({
        program: process.execPath,
        args: [bundled, ...args.slice(1)],
        env: { ...process.env, HOME: home },
        detached: true
      })
      const closed = once(child, 'close')
      let stderr = ''
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        stderr = (stderr + chunk.slice(-4096)).slice(-4096)
      })
      try {
        expect(await closed).toEqual([1, null])
        expect(stderr).toContain('WSL history indexer batch was disarmed before execution')
        await expect(readFile(ran, 'utf8')).rejects.toThrow()
      } finally {
        child.stdin.end()
      }
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'a productive guest import preserves JSON framing and marker debt',
  async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-history-guest-'))
    try {
      const bundled = await bundleGuest(home)
      const sourceHome = join(home, 'source')
      const storeHome = join(home, 'store')
      const day = 'sessions/2026/11/18'
      const rollout = 'rollout-2026-11-18T10-00-00-0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51.jsonl'
      const contents = 'source rollout\n'
      await mkdir(join(sourceHome, day), { recursive: true })
      await mkdir(storeHome)
      await writeFile(join(sourceHome, day, rollout), contents)
      const child = spawnProcess({
        program: process.execPath,
        args: [bundled],
        env: { ...process.env, HOME: home }
      })
      const closed = once(child, 'close')
      let stderr = ''
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        stderr = (stderr + chunk.slice(-4096)).slice(-4096)
      })
      const lines = createInterface({ input: child.stdout })
      const entries = lines[Symbol.asyncIterator]()
      const read = async (): Promise<unknown> => {
        const entry = await entries.next()
        if (entry.done) {
          await closed
          throw new Error(`WSL history guest ended early: ${stderr}`)
        }
        return JSON.parse(entry.value)
      }
      try {
        expect(await read()).toEqual({ id: 0, event: 'ready' })
        child.stdin.write(`${JSON.stringify({ id: 1, op: 'import', sourceHome, storeHome })}\n`)
        expect(await read()).toEqual({ id: 1, result: 'imported', pending: [rollout] })
        expect(await readFile(join(storeHome, day, rollout), 'utf8')).toBe(contents)
        child.stdin.write(`${JSON.stringify({ id: 2, op: 'has-markers', storeHome })}\n`)
        expect(await read()).toEqual({ id: 2, result: 'pending', pending: [rollout] })
        child.stdin.end()
        expect(await closed).toEqual([0, null])
      } finally {
        child.stdin.end()
        lines.close()
        await closed.catch(() => {})
      }
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  },
  15_000
)

it
  .skipIf(process.platform !== 'linux')
  .each(['normal', 'stalled-cleanup', 'unconfirmed-group', 'owner-killed'])(
  'holds guarded WSL publication through indexer retirement (%s)',
  async (scenario) => {
    const home = await mkdtemp(join(tmpdir(), 'orca-history-heal-'))
    try {
      const bundled = await bundleGuest(home)
      const storeHome = join(home, 'store')
      const storeDb = join(
        home,
        '.local',
        'share',
        'orca',
        'codex-account-history',
        'publication.sqlite'
      )
      const retired = join(home, 'indexer-retired')
      const clearing = join(home, 'marker-removal-started')
      const groupChecked = join(home, 'group-check-started')
      const groupAbsent = join(home, 'group-absence-confirmed')
      const preload = join(home, 'stalled-marker-removal.cjs')
      const indexerScript = join(home, 'indexer.cjs')
      const stalls = scenario === 'stalled-cleanup'
      const delaysGroupProof = scenario === 'unconfirmed-group'
      const killsOwner = scenario === 'owner-killed'
      const shell = join(home, 'sh')
      await mkdir(storeHome)
      await writeFile(shell, '#!/bin/sh\nexec /bin/sh -c "$2"\n', { mode: 0o700 })
      await writeFile(
        join(home, 'getent'),
        `#!/bin/sh\nprintf '%s\\n' 'fixture:x:1:1:fixture:${home}:${shell}'\n`,
        { mode: 0o700 }
      )
      await writeFile(
        indexerScript,
        `const { DatabaseSync } = require('node:sqlite')
const { writeFileSync } = require('node:fs')
const input = require('node:readline').createInterface({ input: process.stdin })
input.on('line', (line) => {
  const { id } = JSON.parse(line)
  if (id) console.log(JSON.stringify({ id, result: {} }))
})
setInterval(() => {}, 60_000)
process.once('SIGTERM', () => {
  setTimeout(() => {
    const rival = new DatabaseSync(${JSON.stringify(storeDb)})
    let stillLocked = false
    try {
      rival.exec('BEGIN IMMEDIATE; ROLLBACK')
    } catch (error) {
      if (!error.message.includes('database is locked')) throw error
      stillLocked = true
    } finally {
      rival.close()
    }
    writeFileSync(${JSON.stringify(retired)}, String(stillLocked))
    process.exit(0)
  }, 2_200)
})
`
      )
      await writeFile(
        join(home, 'codex'),
        `#!/bin/sh\nexec ${quotePosixShell(process.execPath)} ${quotePosixShell(indexerScript)} "$@"\n`,
        { mode: 0o700 }
      )
      if (stalls) {
        await writeFile(
          preload,
          `const fs = require('node:fs/promises')
const rm = fs.rm
fs.rm = (path, options) => {
  if (!path.endsWith('/rollout-stalled')) return rm(path, options)
  require('node:fs').writeFileSync(${JSON.stringify(clearing)}, 'started')
  setInterval(() => {}, 60_000)
  return new Promise(() => {})
}
`
        )
      } else if (delaysGroupProof) {
        await writeFile(
          preload,
          `const fs = require('node:fs')
const kill = process.kill
let checked = false
process.kill = (pid, signal) => {
  if (pid < 0 && signal === 0 && !fs.existsSync(${JSON.stringify(groupAbsent)})) {
    if (!checked) {
      checked = true
      fs.writeFileSync(${JSON.stringify(groupChecked)}, 'started')
    }
    return true
  }
  return kill.call(process, pid, signal)
}
`
        )
      }
      const child = spawnProcess({
        program: process.execPath,
        args: stalls || delaysGroupProof ? ['--require', preload, bundled] : [bundled],
        env: { ...process.env, HOME: home, PATH: `${home}:${process.env.PATH ?? ''}` }
      })
      const closed = once(child, 'close')
      const lines = createInterface({ input: child.stdout })
      const entries = lines[Symbol.asyncIterator]()
      try {
        expect((await entries.next()).value).toBe('{"id":0,"event":"ready"}')
        child.stdin.write(
          `${JSON.stringify({ id: 1, op: 'heal-open', storeHome, timeoutMs: 8000 })}\n`
        )
        expect((await entries.next()).value).toBe('{"id":1,"event":"ready"}')
        if (killsOwner) {
          const markers = join(home, '.local', 'share', 'orca', 'codex-index-pending')
          await mkdir(markers, { recursive: true })
          await writeFile(join(markers, 'rollout-active'), '')
          expect(child.kill('SIGKILL')).toBe(true)
          const successor = spawnProcess({
            program: process.execPath,
            args: [bundled],
            env: { ...process.env, HOME: home }
          })
          const successorClosed = once(successor, 'close')
          const successorLines = createInterface({ input: successor.stdout })
          const replies = successorLines[Symbol.asyncIterator]()
          const inspect = async (id: number): Promise<unknown> => {
            successor.stdin.write(`${JSON.stringify({ id, op: 'has-markers', storeHome })}\n`)
            return JSON.parse((await replies.next()).value ?? 'null')
          }
          try {
            expect((await replies.next()).value).toBe('{"id":0,"event":"ready"}')
            expect(await inspect(1)).toEqual({ id: 1, result: 'pending', pendingIncomplete: true })
            await expect
              .poll(() => readFile(retired, 'utf8').catch(() => ''), { timeout: 6000 })
              .toMatch(/^(true|false)$/)
            await expect
              .poll(() => inspect(2), { timeout: 6000 })
              .toEqual({
                id: 2,
                result: 'pending',
                pending: ['rollout-active']
              })
          } finally {
            successor.stdin.end()
            successorLines.close()
            await successorClosed
          }
          return
        }
        if (stalls) {
          child.stdin.write('{"id":2,"op":"heal-clear","batchId":1,"names":["rollout-stalled"]}\n')
          await expect
            .poll(() => readFile(clearing, 'utf8').catch(() => ''), { timeout: 3_000 })
            .toBe('started')
        }
        child.stdin.end()
        if (delaysGroupProof) {
          await expect
            .poll(() => readFile(groupChecked, 'utf8').catch(() => ''), { timeout: 5_000 })
            .toBe('started')
          const rival = new DatabaseSync(storeDb)
          try {
            // The one-shot provider group wait may time out, but the lock must still be held.
            await expect(
              waitForPromiseWithSignal(closed, AbortSignal.timeout(2_500))
            ).rejects.toMatchObject({ name: 'TimeoutError' })
            expect(() => rival.exec('BEGIN IMMEDIATE; ROLLBACK')).toThrow('database is locked')
          } finally {
            rival.close()
            await writeFile(groupAbsent, 'confirmed')
          }
        }
        const result = await waitForPromiseWithSignal(closed, AbortSignal.timeout(6_000))
        // A prematurely killed owner can close its pipes before the fixture indexer retires.
        await expect
          .poll(() => readFile(retired, 'utf8').catch(() => ''), { timeout: 3_000 })
          .toMatch(/^(true|false)$/)
        expect(await readFile(retired, 'utf8')).toBe('true')
        expect(result).toEqual(stalls ? [null, 'SIGKILL'] : [0, null])
        const next = new DatabaseSync(storeDb)
        try {
          next.exec('BEGIN IMMEDIATE; ROLLBACK')
        } finally {
          next.close()
        }
      } finally {
        child.stdin.end()
        lines.close()
        child.kill('SIGKILL')
        await closed.catch(() => {})
      }
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  },
  15_000
)

it.skipIf(process.platform !== 'linux')(
  'retires publication when a portable supervisor dies before reporting its writer group',
  async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-history-supervisor-kill-'))
    try {
      const bundled = await bundleGuest(home)
      const storeHome = join(home, 'store')
      const storeDb = join(
        home,
        '.local',
        'share',
        'orca',
        'codex-account-history',
        'publication.sqlite'
      )
      const preload = join(home, 'kill-supervisor.cjs')
      const ran = join(home, 'writer-ran')
      await mkdir(storeHome)
      await writeFile(
        join(home, 'codex'),
        `#!/bin/sh\nprintf ran > ${quotePosixShell(ran)}\nexit 0\n`,
        { mode: 0o700 }
      )
      await writeFile(
        preload,
        `const cp = require('node:child_process')
const spawn = cp.spawn
let killed = false
cp.spawn = (...args) => {
  const child = spawn.apply(cp, args)
  const options = args[2]
  if (!killed && options && options.env && options.env.ORCA_PROVIDER_SUPERVISOR_SPEC && child.pid) {
    killed = true
    try { process.kill(child.pid, 'SIGKILL') } catch {}
  }
  return child
}
`
      )
      const child = spawnProcess({
        program: process.execPath,
        args: ['--require', preload, bundled],
        env: { ...process.env, HOME: home, PATH: `${home}:${process.env.PATH ?? ''}` }
      })
      const closed = once(child, 'close')
      const lines = createInterface({ input: child.stdout })
      const entries = lines[Symbol.asyncIterator]()
      try {
        expect((await entries.next()).value).toBe('{"id":0,"event":"ready"}')
        child.stdin.write(
          `${JSON.stringify({ id: 1, op: 'heal-open', storeHome, timeoutMs: 8000 })}\n`
        )
        const reply = await waitForPromiseWithSignal(entries.next(), AbortSignal.timeout(5_000))
        expect(JSON.parse(reply.value ?? 'null')).toMatchObject({
          id: 1,
          error: expect.any(String)
        })
        child.stdin.end()
        expect(await waitForPromiseWithSignal(closed, AbortSignal.timeout(5_000))).toEqual([
          0,
          null
        ])
        const next = new DatabaseSync(storeDb)
        try {
          next.exec('BEGIN IMMEDIATE; ROLLBACK')
        } finally {
          next.close()
        }
        await expect(readFile(ran, 'utf8')).rejects.toThrow()
      } finally {
        child.stdin.end()
        lines.close()
        child.kill('SIGKILL')
        await closed.catch(() => {})
      }
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  },
  20_000
)

it.skipIf(process.platform !== 'linux')(
  'bounds helper exit while keeping indexer fence when an unconfirmed group lingers',
  async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-history-linger-group-'))
    try {
      const bundled = await bundleGuest(home)
      const storeHome = join(home, 'store')
      const groupAbsent = join(home, 'group-absent')
      const preload = join(home, 'linger-group.cjs')
      const indexerScript = join(home, 'indexer.cjs')
      const shell = join(home, 'sh')
      await mkdir(storeHome)
      await writeFile(shell, '#!/bin/sh\nexec /bin/sh -c "$2"\n', { mode: 0o700 })
      await writeFile(
        join(home, 'getent'),
        `#!/bin/sh\nprintf '%s\\n' 'fixture:x:1:1:fixture:${home}:${shell}'\n`,
        { mode: 0o700 }
      )
      await writeFile(
        indexerScript,
        `const input = require('node:readline').createInterface({ input: process.stdin })
input.on('line', (line) => {
  const { id } = JSON.parse(line)
  if (id) console.log(JSON.stringify({ id, result: {} }))
})
setInterval(() => {}, 60_000)
`
      )
      await writeFile(
        join(home, 'codex'),
        `#!/bin/sh\nexec ${quotePosixShell(process.execPath)} ${quotePosixShell(indexerScript)} "$@"\n`,
        { mode: 0o700 }
      )
      await writeFile(
        preload,
        `const fs = require('node:fs')
const kill = process.kill
process.kill = (pid, signal) => {
  if (pid < 0 && signal === 0 && !fs.existsSync(${JSON.stringify(groupAbsent)})) {
    return true
  }
  return kill.call(process, pid, signal)
}
`
      )
      const child = spawnProcess({
        program: process.execPath,
        args: ['--require', preload, bundled],
        env: { ...process.env, HOME: home, PATH: `${home}:${process.env.PATH ?? ''}` }
      })
      const closed = once(child, 'close')
      const lines = createInterface({ input: child.stdout })
      const entries = lines[Symbol.asyncIterator]()
      try {
        expect((await entries.next()).value).toBe('{"id":0,"event":"ready"}')
        child.stdin.write(
          `${JSON.stringify({ id: 1, op: 'heal-open', storeHome, timeoutMs: 8000 })}\n`
        )
        expect((await entries.next()).value).toBe('{"id":1,"event":"ready"}')
        const markers = join(home, '.local', 'share', 'orca', 'codex-index-pending')
        await mkdir(markers, { recursive: true })
        await writeFile(join(markers, 'rollout-linger'), '')
        child.stdin.end()
        expect(await waitForPromiseWithSignal(closed, AbortSignal.timeout(12_000))).toEqual([
          0,
          null
        ])
      } finally {
        child.stdin.end()
        lines.close()
        child.kill('SIGKILL')
        await closed.catch(() => {})
      }

      const successor = spawnProcess({
        program: process.execPath,
        args: ['--require', preload, bundled],
        env: { ...process.env, HOME: home }
      })
      const successorClosed = once(successor, 'close')
      const successorLines = createInterface({ input: successor.stdout })
      const replies = successorLines[Symbol.asyncIterator]()
      const inspect = async (id: number): Promise<unknown> => {
        successor.stdin.write(`${JSON.stringify({ id, op: 'has-markers', storeHome })}\n`)
        return JSON.parse((await replies.next()).value ?? 'null')
      }
      try {
        expect((await replies.next()).value).toBe('{"id":0,"event":"ready"}')
        expect(await inspect(1)).toEqual({ id: 1, result: 'pending', pendingIncomplete: true })
        await writeFile(groupAbsent, 'confirmed')
        expect(await inspect(2)).toEqual({
          id: 2,
          result: 'pending',
          pending: ['rollout-linger']
        })
      } finally {
        successor.stdin.end()
        successorLines.close()
        await successorClosed
      }
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  },
  25_000
)
