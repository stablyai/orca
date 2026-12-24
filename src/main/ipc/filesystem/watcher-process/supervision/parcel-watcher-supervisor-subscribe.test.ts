import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { WatcherProcessSupervisor } from './parcel-watcher-process-supervisor'

// Speaks the child protocol: acks every watch except `pending`, and, like the real child mid-setup,
// answers a cancel with cancel-requires-restart.
const CHILD = `
const { appendFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const log = (line) => appendFileSync(join(__dirname, 'log'), line + '\\n')
log('start')
writeFileSync(join(__dirname, 'pid'), String(process.pid))
process.on('message', (m) => {
  log(m.op)
  if (m.op === 'subscribe') {
    process.send({ op: 'subscribe-started', id: m.id })
    if (!m.dir.endsWith('pending')) process.send({ op: 'subscribed', id: m.id })
  } else if (m.op === 'cancel-subscribe') {
    process.send({ op: 'cancel-requires-restart', id: m.id })
  } else if (m.op === 'unsubscribe') {
    process.send({ op: 'unsubscribed', id: m.id })
  }
})
`

const roots: string[] = []
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })))

// Checked from the parent: Windows kills the child without running any exit handler.
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM'
  }
}

it.each(['shallow', 'file'] as const)(
  'closing a pending %s watch unsubscribes it without restarting the shared child',
  async (mode) => {
    const root = mkdtempSync(join(tmpdir(), 'watcher-setup-abort-'))
    roots.push(root)
    const entryPath = join(root, 'child.cjs')
    writeFileSync(entryPath, CHILD)
    for (const dir of ['held', 'pending']) {
      mkdirSync(join(root, dir))
    }
    const log = (): string[] => readFileSync(join(root, 'log'), 'utf8').trim().split('\n')
    const supervisor = new WatcherProcessSupervisor({
      entryPath,
      useInProcessVitestFallback: false
    })
    try {
      const held = await supervisor.subscribe(join(root, 'held'), () => {}, { mode })
      const controller = new AbortController()
      const pending = supervisor
        .subscribe(join(root, 'pending'), () => {}, { mode }, { signal: controller.signal })
        .catch(() => undefined)
      await vi.waitFor(() => expect(log().filter((op) => op === 'subscribe')).toHaveLength(2))
      controller.abort()
      await pending
      await vi.waitFor(() => expect(log()).toContain('unsubscribe'))
      // With no record left, releasing the other watch leaves the child idle, so it is stopped.
      const pid = Number(readFileSync(join(root, 'pid'), 'utf8'))
      await held.unsubscribe()
      await vi.waitFor(() => expect(isAlive(pid)).toBe(false), { timeout: 5_000 })
      expect(log().filter((op) => op === 'start')).toHaveLength(1)
      expect(log()).not.toContain('cancel-subscribe')
    } finally {
      await supervisor.disposeAndWait()
    }
  }
)
