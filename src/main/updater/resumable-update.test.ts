import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { enableResume } from './resumable-update'

it.each(['def', 'bad'])('only hands off verified bytes after resuming with %s', async (tail) => {
  const root = await mkdtemp(join(tmpdir(), 'orca-resume-'))
  const pending = join(root, 'pending')
  const target = join(pending, 'temp-update.zip')
  const url = new URL('https://example.org/update.zip')
  const options = {
    cancellationToken: new EventEmitter(),
    sha512: createHash('sha512').update('abcdef').digest('base64')
  }
  try {
    await mkdir(pending)
    const first = {
      async download(_url: URL, destination: string, _options: typeof options) {
        await writeFile(destination, 'abc')
        throw new Error('connection reset')
      }
    }
    enableResume({ httpExecutor: first }, async () => {
      throw new Error('unexpected range')
    })
    await expect(first.download(url, target, options)).rejects.toThrow('connection reset')
    await rm(pending, { recursive: true })
    await mkdir(pending)
    const retry = {
      async download(_url: URL, destination: string, _options: typeof options) {
        await writeFile(destination, 'full download fallback')
        return destination
      }
    }
    enableResume({ httpExecutor: retry }, async (_, init) => {
      expect(new Headers(init.headers).get('Range')).toBe('bytes=3-')
      return new Response(tail, { status: 206, headers: { 'Content-Range': 'bytes 3-5/6' } })
    })
    await retry.download(url, target, options)
    expect(await readFile(target, 'utf8')).toBe(
      tail === 'def' ? 'abcdef' : 'full download fallback'
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
