import { watch } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { expect, it } from 'vitest'
import { createUsageScanWorkerTransport } from '../usage/scan-worker/usage-scan-worker-cache-cleanup'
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
        watcher.on('change', (_event, file) => {
          if (file === 'reader-ready') {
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
