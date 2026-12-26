import { existsSync, watch } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { expect, it } from 'vitest'
import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'
import { UsageScanWorkerClient } from '../../../usage/scan-worker/usage-scan-worker-client'
import { createUsageScanWorkerTransport } from '../../../usage/scan-worker/usage-scan-worker-cache-cleanup'
import { installVibeHistoryFixture } from './vibe-history-reader.test-fixture'

it.skipIf(process.platform === 'win32')(
  'reaps a live reader and removes its private copy after unexpected worker exit',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'vibe-retirement-'))
    const source = join(root, 'session')
    await installVibeHistoryFixture(root)
    const watcher = watch(root)
    let worker: Worker | undefined
    try {
      await mkdir(source)
      await writeFile(join(source, 'usage'), 'hold')
      const started = new Promise<void>((resolve, reject) => {
        watcher.on('error', reject)
        watcher.on('change', () => {
          if (existsSync(join(root, 'reader-ready'))) {
            resolve()
          }
        })
      })
      const transport = createUsageScanWorkerTransport(() => {
        worker = new Worker(
          `
        const { workerData } = require('node:worker_threads')
        require(workerData.loader)
        const { readVibeStoredHistory } = require(workerData.reader)
        void readVibeStoredHistory(workerData.source, 'session', undefined, 'metadata')
      `,
          {
            eval: true,
            execArgv: [],
            env: { ...process.env, PATH: root + delimiter + process.env.PATH },
            workerData: {
              source,
              vibeHistoryOwner: true,
              loader: createRequire(import.meta.url).resolve('tsx/cjs'),
              reader: fileURLToPath(new URL('./vibe-stored-history.ts', import.meta.url))
            }
          }
        )
        return worker
      })
      const retired = new Promise((resolve, reject) => {
        transport.on('exit', resolve)
        transport.on('error', reject)
      })
      await Promise.race([
        started,
        retired.then(() => {
          throw new Error('Worker exited before read')
        })
      ])
      const child = JSON.parse(await readFile(join(root, 'reader-ready'), 'utf8'))
      await worker?.terminate()
      await retired
      expect(() => process.kill(child.pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }))
      await expect(stat(child.home)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      watcher.close()
      await worker?.terminate()
      await rm(root, { recursive: true, force: true })
    }
  }
)

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'requires both reader close and private copy removal before certifying retirement',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'vibe-retirement-'))
    const reader = join(root, 'reader')
    const ready = Promise.withResolvers<string>()
    await writeFile(
      reader,
      `#!/bin/sh\nexec ${quotePosixShell(process.execPath)} -e 'process.stdout.write(Buffer.alloc(8 * 1024 * 1024))'\n`,
      {
        mode: 0o700
      }
    )
    const client = new UsageScanWorkerClient({
      workerFactory() {
        const worker = new Worker(
          `
          const { parentPort, workerData } = require('node:worker_threads')
          require(workerData.loader)
          const { acquireVibeHistoryLease } = require(workerData.lease)
          async function read() {
            const lease = acquireVibeHistoryLease()
            const home = await lease.home
            const child = await lease.start(workerData.reader, process.env)
            child.stdout.once('data', () => {
              child.stdout.pause()
              parentPort.postMessage(home)
            })
          }
          void read()
        `,
          {
            eval: true,
            execArgv: [],
            workerData: {
              reader,
              vibeHistoryOwner: true,
              loader: createRequire(import.meta.url).resolve('tsx/cjs'),
              lease: fileURLToPath(new URL('./vibe-history-worker-lease.ts', import.meta.url))
            }
          }
        )
        worker.on('error', ready.reject)
        worker.on('message', (message) => {
          if (typeof message === 'string') {
            ready.resolve(message)
          }
        })
        return worker
      }
    })
    const active = client
      .splitCacheFile({ cacheFile: join(root, 'cache'), sourceKey: 'files' })
      .catch(() => {})
    let home: string | undefined
    try {
      home = await ready.promise
      await writeFile(join(home, 'private-copy'), 'synthetic')
      await chmod(home, 0o500)
      await expect(client.dispose()).rejects.toMatchObject({
        code: expect.stringMatching(/^(?:EACCES|EPERM|ENOTEMPTY)$/)
      })
      expect(await readFile(join(home, 'private-copy'), 'utf8')).toBe('synthetic')
      await chmod(home, 0o700)
      await client.dispose()
      await expect(stat(home)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      if (home) {
        await chmod(home, 0o700).catch(() => {})
      }
      await client.dispose().catch(() => {})
      await active
      await rm(root, { recursive: true, force: true })
      if (home) {
        await rm(home, { recursive: true, force: true })
      }
    }
  }
)
