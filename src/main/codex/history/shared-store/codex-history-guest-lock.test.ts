import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { spawnProcess } from '@orca/process-host'
import { expect, it } from 'vitest'
import { CodexHistoryGuestLock } from './codex-history-guest-lock'

it('excludes another guest process and releases publication ownership when an owner dies', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-codex-history-lock-'))
  const file = join(dir, 'publish.sqlite')
  const peer = join(dir, 'owner.cjs')
  try {
    await build({
      stdin: {
        resolveDir: dirname(fileURLToPath(import.meta.url)),
        contents: `
          import { CodexHistoryGuestLock } from './codex-history-guest-lock'
          const lock = new CodexHistoryGuestLock(process.argv[2])
          lock.run(async () => {
            process.stdout.write('held\\n')
            process.stdin.resume()
            await new Promise((resolve) => process.stdin.once('end', resolve))
          }).finally(() => lock.close())
        `
      },
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outfile: peer
    })
    const lock = new CodexHistoryGuestLock(file)
    try {
      const child = spawnProcess({ program: process.execPath, args: [peer, file] })
      let stderr = ''
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        stderr = (stderr + chunk.slice(-4096)).slice(-4096)
      })
      const closed = once(child, 'close')
      try {
        await Promise.race([
          once(child.stdout, 'data').then(([chunk]) => {
            expect(String(chunk)).toBe('held\n')
          }),
          closed.then(([code, signal]) => {
            throw new Error(
              `History lock owner exited before acquiring it (${code ?? signal}): ${stderr}`
            )
          })
        ])
        expect(await lock.run(async () => 'published')).toBeNull()
        expect(child.kill('SIGKILL')).toBe(true)
        expect(await closed).toEqual([null, 'SIGKILL'])
        expect(await lock.run(async () => 'published')).toBe('published')
      } finally {
        child.stdin.end()
        await closed.catch(() => {})
      }
    } finally {
      lock.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
