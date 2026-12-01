import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { spawnProcess } from '@orca/process-host'
import { build } from 'esbuild'
import { expect, it } from 'vitest'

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

it.skipIf(process.platform === 'win32')(
  'holds the publication lock through an indexer write during disconnect cleanup',
  async () => {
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
      const shell = join(home, 'sh')
      await mkdir(storeHome)
      await writeFile(shell, '#!/bin/sh\nexec /bin/sh -c "$2"\n', { mode: 0o700 })
      await writeFile(
        join(home, 'getent'),
        `#!/bin/sh\nprintf '%s\\n' 'fixture:x:1:1:fixture:${home}:${shell}'\n`,
        { mode: 0o700 }
      )
      await writeFile(
        join(home, 'codex'),
        `#!${process.execPath}
const { DatabaseSync } = require('node:sqlite')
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
`,
        { mode: 0o700 }
      )
      const child = spawnProcess({
        program: process.execPath,
        args: [bundled],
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
        child.stdin.end()
        const result = await closed
        // A prematurely killed owner can close its pipes before the fixture indexer retires.
        const lockAtLastWrite = await readFile(retired, 'utf8').catch(async () => {
          await delay(1_500)
          return readFile(retired, 'utf8')
        })
        expect(lockAtLastWrite).toBe('true')
        expect(result).toEqual([0, null])
        const next = new DatabaseSync(storeDb)
        try {
          next.exec('BEGIN IMMEDIATE; ROLLBACK')
        } finally {
          next.close()
        }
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
