import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readCodexHomeFactsInWorker, type CodexHomeReadJob } from './codex-home-read-worker'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function writeWorkerFixture(filename: string, source: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-codex-home-worker-'))
  dirs.push(dir)
  const path = join(dir, filename)
  writeFileSync(path, source, 'utf8')
  return path
}

const sampleJob: CodexHomeReadJob = {
  launchEnv: { HOME: '/tmp/home' },
  ownership: null
}

describe('readCodexHomeFactsInWorker', () => {
  it('resolves facts only after the worker posts and exits', async () => {
    const workerPath = writeWorkerFixture(
      'ok.cjs',
      `const { parentPort } = require('node:worker_threads')
parentPort.postMessage({ ok: true, facts: { customOverride: true, verdict: null } })
parentPort.close()
`
    )
    const facts = await readCodexHomeFactsInWorker(sampleJob, { workerPath })
    expect(facts).toEqual({ customOverride: true, verdict: null })
  })

  it('rejects cleanly when the worker reports an error or crashes', async () => {
    const failingPath = writeWorkerFixture(
      'fail.cjs',
      `const { parentPort } = require('node:worker_threads')
parentPort.postMessage({ ok: false, error: 'disk unreadable' })
parentPort.close()
`
    )
    await expect(
      readCodexHomeFactsInWorker(sampleJob, { workerPath: failingPath })
    ).rejects.toThrow('disk unreadable')

    const crashingPath = writeWorkerFixture('crash.cjs', `throw new Error('worker crashed')\n`)
    await expect(
      readCodexHomeFactsInWorker(sampleJob, { workerPath: crashingPath })
    ).rejects.toThrow('worker crashed')

    const postThenThrow = writeWorkerFixture(
      'post-throw.cjs',
      `const { parentPort } = require('node:worker_threads')
parentPort.postMessage({ ok: true, facts: { customOverride: false, verdict: null } })
throw new Error('late crash')
`
    )
    await expect(
      readCodexHomeFactsInWorker(sampleJob, { workerPath: postThenThrow })
    ).rejects.toThrow('late crash')

    const postThenNonZeroExit = writeWorkerFixture(
      'post-exit.cjs',
      `const { parentPort } = require('node:worker_threads')
parentPort.postMessage({ ok: true, facts: { customOverride: false, verdict: null } })
process.exit(7)
`
    )
    await expect(
      readCodexHomeFactsInWorker(sampleJob, { workerPath: postThenNonZeroExit })
    ).rejects.toThrow('exited (7)')
  })

  it('terminates the worker on abort or timeout, notifies onExit, and rejects without spawning when already aborted', async () => {
    const preAborted = new AbortController()
    preAborted.abort(new Error('aborted before spawn'))
    await expect(
      readCodexHomeFactsInWorker(sampleJob, {
        workerPath: '/nonexistent/never-spawned.cjs',
        signal: preAborted.signal
      })
    ).rejects.toThrow('aborted before spawn')

    const hangingPath = writeWorkerFixture('hang.cjs', `setInterval(() => {}, 60_000)\n`)

    const midAbort = new AbortController()
    let resolveExit!: (code: number) => void
    const exitPromise = new Promise<number>((resolve) => {
      resolveExit = resolve
    })
    const abortPromise = readCodexHomeFactsInWorker(sampleJob, {
      workerPath: hangingPath,
      signal: midAbort.signal,
      timeoutMs: 10_000,
      onExit: (code) => resolveExit(code)
    })
    midAbort.abort(new Error('cancelled while running'))
    await expect(abortPromise).rejects.toThrow('cancelled while running')
    await expect(exitPromise).resolves.toBeTypeOf('number')

    await expect(
      readCodexHomeFactsInWorker(sampleJob, { workerPath: hangingPath, timeoutMs: 50 })
    ).rejects.toThrow('The Codex home read timed out')
  })
})
