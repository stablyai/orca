import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { spawnProcess } from '@orca/process-host'
import { build } from 'esbuild'
import { expect, it } from 'vitest'

it.skipIf(process.platform === 'win32')(
  'a productive guest import preserves JSON framing and marker debt',
  async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-history-guest-'))
    try {
      const bundled = join(home, 'history.cjs')
      await build({
        entryPoints: [join(import.meta.dirname, 'codex-account-history-wsl-entry.ts')],
        outfile: bundled,
        platform: 'node',
        target: 'node18',
        format: 'cjs',
        bundle: true
      })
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
