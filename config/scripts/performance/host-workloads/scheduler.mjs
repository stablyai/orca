import { totalmem } from 'node:os'
import { HeavyCommandQueue } from './queue.mjs'
import { Governor } from './host.mjs'

// Single heavy slot for the experiment. Memory and disk floors follow #62611.
const gib = 1024 ** 3
const minimumMemory = Math.min(4 * gib, Math.max(gib / 2, totalmem() / 4))
const workerLimit = totalmem() >= 12 * gib ? 2 : 1

export class Scheduler {
  queue = new HeavyCommandQueue()
  entries = new Map()
  governor = new Governor()
  turn = new Map()
  count = 0
  released = 0

  constructor(mode = 'adaptive', clock = () => performance.now()) {
    this.mode = mode
    this.clock = clock
  }

  sample(sample) {
    const { availableMemoryBytes, freeDiskBytes, level } = sample
    const missing = availableMemoryBytes == null || freeDiskBytes == null
    const unsafe =
      (availableMemoryBytes != null && availableMemoryBytes < minimumMemory) ||
      (freeDiskBytes != null && freeDiskBytes < 40 * gib)
    this.sampleAt = sample.at
    if (this.mode === 'fifo') {
      this.width = missing || unsafe || level >= 2 ? 0 : workerLimit
    } else {
      const limit = this.governor.update(missing ? { ...sample, cpu: null } : sample)
      this.width = unsafe ? 0 : Math.min(workerLimit, limit)
    }
    this.pump()
  }

  submit(job, task, signal) {
    if (signal?.aborted) {
      return Promise.reject(signal.reason)
    }
    if (!['build', 'test', 'pack'].includes(job.kind) || this.mode === 'off') {
      return Promise.resolve().then(() => {
        signal?.throwIfAborted()
        return task(undefined, signal)
      })
    }
    return new Promise((resolve, reject) => {
      const lease = this.queue.enqueue(job.bot, this.clock())
      const entry = {
        foreground: job.foreground,
        bot: job.bot,
        lease,
        signal,
        task,
        resolve,
        reject
      }
      entry.cancel = () => {
        if (!entry.started) {
          this.finish(entry, signal.reason)
        }
      }
      signal?.addEventListener('abort', entry.cancel, { once: true })
      entry.timer = setTimeout(() => {
        this.finish(entry, new Error('No safe slot within 60s. Cancelled before launch.'))
      }, 60000)
      this.entries.set(lease.id, entry)
      this.pump()
    })
  }

  finish(entry, error, value) {
    clearTimeout(entry.timer)
    entry.signal?.removeEventListener('abort', entry.cancel)
    if (this.queue.release(entry.lease) !== 1) {
      throw new Error('Reservation already released')
    }
    this.released++
    this.entries.delete(entry.lease.id)
    if (error || entry.signal?.aborted) {
      entry.reject(error ?? entry.signal.reason)
    } else {
      entry.resolve(value)
    }
    this.pump()
  }

  select(jobs) {
    const first = jobs[0]
    if (this.mode === 'fifo' || this.clock() - first.queuedAt >= 30000) {
      return this.entries.get(first.id).lease
    }
    const foreground = jobs.filter((job) => this.entries.get(job.id).foreground)
    const background = jobs.filter((job) => !this.entries.get(job.id).foreground)
    const pool =
      foreground.length && (!this.lastForeground || !background.length) ? foreground : background
    const rank = (job) => this.turn.get(job.bot) ?? 0
    const next = pool.reduce((a, b) => (rank(a) <= rank(b) ? a : b))
    return this.entries.get(next.id).lease
  }

  pump() {
    if (!this.entries.size || !this.width || this.clock() - this.sampleAt > 5000) {
      return
    }
    const lease = this.queue.admit((jobs) => this.select(jobs))
    if (!lease) {
      return
    }
    const entry = this.entries.get(lease.id)
    clearTimeout(entry.timer)
    entry.started = true
    this.queue.started(lease)
    this.lastForeground = entry.foreground
    this.turn.set(entry.bot, ++this.count)
    const width = this.width
    Promise.resolve()
      .then(() => {
        entry.signal?.throwIfAborted()
        return entry.task(width, entry.signal)
      })
      .then(
        (result) => this.finish(entry, null, result),
        (error) => this.finish(entry, error || new Error('Tool failed'))
      )
  }
}
