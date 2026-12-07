import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PluginEventName } from '../../../../shared/plugins/manifest/plugin-manifest'
import { startPluginWorker } from './plugin-host-process'
import type { PluginWorkerHandle, PluginWorkerLogSink } from './plugin-host-process-types'

// Speaks the worker IPC the host speaks. `mainEntry: 'stall'` records events and never answers.
const WORKER_ENTRY = `
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')
const received = []
let root = ''
let stall = false
process.on('message', (message) => {
  if (!message || typeof message !== 'object') return
  if (message.kind === 'evt' && message.event === 'init') {
    root = message.payload.pluginRoot
    stall = message.payload.mainEntry === 'stall'
    process.send({ orca: 1, kind: 'evt', event: 'ready', payload: { commands: [] } })
    return
  }
  if (message.kind === 'evt' && message.event === 'shutdown') {
    process.exit(0)
  }
  if (message.kind !== 'req' || message.method !== 'event.deliver') return
  received.push(message.params.payload.seq)
  writeFileSync(join(root, 'received.json'), JSON.stringify(received))
  if (!stall) process.send({ orca: 1, kind: 'res', id: message.id, result: null })
})
`

const STATUS_EVENT: PluginEventName = 'agent.status.changed'
const BURST_COUNT = 65
const STARTUP_FLUSH_COUNT = 100
const UNANSWERED_COUNT = 70
const UNANSWERED_EVENT_TIMEOUT_MS = 500

describe('plugin worker event delivery', () => {
  const dirs: string[] = []
  const handles: PluginWorkerHandle[] = []

  afterEach(async () => {
    await Promise.all(handles.splice(0).map((handle) => handle.dispose().catch(() => undefined)))
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  async function workerDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'orca-plugin-event-burst-'))
    dirs.push(dir)
    await writeFile(join(dir, 'worker.cjs'), WORKER_ENTRY)
    return dir
  }

  function startWorker(
    dir: string,
    mainEntry: string,
    log: PluginWorkerLogSink,
    eventTimeoutMs?: number
  ): Promise<PluginWorkerHandle> {
    const pending = startPluginWorker({
      pluginId: mainEntry === 'stall' ? 'test.stall' : 'test.burst',
      rootDir: dir,
      mainEntry,
      entryPath: join(dir, 'worker.cjs'),
      grantedCapabilities: [],
      executeHostCall: async () => ({ ok: true, value: null }),
      log,
      ...(eventTimeoutMs === undefined ? {} : { eventTimeoutMs })
    })
    return pending.then((handle) => {
      handles.push(handle)
      return handle
    })
  }

  async function receivedSeqs(dir: string): Promise<number[]> {
    const parsed: unknown = JSON.parse(await readFile(join(dir, 'received.json'), 'utf8'))
    if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== 'number')) {
      throw new Error('worker receipt is not a number list')
    }
    return parsed
  }

  function deliverSeqs(handle: PluginWorkerHandle, seqs: readonly number[]): void {
    for (const seq of seqs) {
      handle.deliverEvent(STATUS_EVENT, { seq })
    }
  }

  it('delivers a burst and a startup flush to a worker that acknowledges immediately', async () => {
    const lines: string[] = []
    const log: PluginWorkerLogSink = (_level, line) => {
      lines.push(line)
    }
    const burstDir = await workerDir()
    const burstSeqs = Array.from({ length: BURST_COUNT }, (_, seq) => seq)
    const burst = await startWorker(burstDir, 'ack', log)
    let burstExited = false
    burst.onExit(() => {
      burstExited = true
    })
    deliverSeqs(burst, burstSeqs)
    await vi.waitFor(async () => {
      expect(await receivedSeqs(burstDir)).toEqual(burstSeqs)
    })
    expect(burstExited).toBe(false)
    expect(lines.join('\n')).not.toContain('exceeded the pending event limit')

    // Held while the worker is still starting, then delivered in one turn once it is ready.
    const startupDir = await workerDir()
    const startupSeqs = Array.from({ length: STARTUP_FLUSH_COUNT }, (_, seq) => seq)
    const buffered: number[] = []
    const starting = startWorker(startupDir, 'ack', log)
    for (const seq of startupSeqs) {
      buffered.push(seq)
    }
    const startup = await starting
    let startupExited = false
    startup.onExit(() => {
      startupExited = true
    })
    deliverSeqs(startup, buffered)
    await vi.waitFor(async () => {
      expect(await receivedSeqs(startupDir)).toEqual(startupSeqs)
    })
    expect(startupExited).toBe(false)
    expect(lines.join('\n')).not.toContain('exceeded the pending event limit')
  })

  it('terminates a worker that never acknowledges by the event timeout', async () => {
    const lines: string[] = []
    const log: PluginWorkerLogSink = (_level, line) => {
      lines.push(line)
    }
    const dir = await workerDir()
    const handle = await startWorker(dir, 'stall', log, UNANSWERED_EVENT_TIMEOUT_MS)
    let exitCode: number | null | undefined
    handle.onExit((code) => {
      exitCode = code
    })
    deliverSeqs(
      handle,
      Array.from({ length: UNANSWERED_COUNT }, (_, seq) => seq)
    )

    expect(lines.join('\n')).not.toContain('exceeded the pending event limit')
    await vi.waitFor(() => {
      expect(exitCode).toBeNull()
      expect(lines.join('\n')).toContain('did not finish within')
    })
  })
})
