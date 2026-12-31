import { mkdtempSync, rmSync } from 'node:fs'
import type * as NodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { HistoryReader } from '../../restoration/history-reader'
import { HistoryManager } from '../history-manager'

const lock = vi.hoisted(() => ({ held: false }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  const readFileSync = (path: string, options: BufferEncoding) => {
    if (lock.held && path.endsWith('meta.json')) {
      throw Object.assign(new Error('resource busy or locked'), { code: 'EBUSY' })
    }
    return actual.readFileSync(path, options)
  }
  return { ...actual, readFileSync }
})

it('keeps the text of a woken terminal whose metadata was locked for a moment', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-history-locked-meta-'))
  const manager = new HistoryManager(dir)
  try {
    await manager.openSession('tab', { cwd: '/start', cols: 80, rows: 24 })
    await manager.closeSession('tab', 0)

    lock.held = true
    manager.reopenSession('tab')
    lock.held = false
    await manager.appendIncrements('tab', 1, [{ kind: 'output', data: 'typed after the wake' }])

    // A crash: nothing closes the session or the manager.
    const restored = await new HistoryReader(dir).detectColdRestore('tab')
    expect(restored?.snapshotAnsi).toContain('typed after the wake')
  } finally {
    lock.held = false
    await manager.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})
