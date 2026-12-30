import { mkdtempSync, promises as fsPromises, rmSync } from 'node:fs'
import type * as NodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { HistoryReader } from '../../restoration/history-reader'
import { HistoryManager } from '../history-manager'

const lock = vi.hoisted(() => ({ held: false }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  const refuse = (path: unknown): void => {
    if (lock.held && String(path).endsWith('meta.json')) {
      throw Object.assign(new Error('resource busy or locked'), { code: 'EBUSY' })
    }
  }
  const readFileSync = (path: string, options: BufferEncoding) => {
    refuse(path)
    return actual.readFileSync(path, options)
  }
  const readFile = async (path: string, options: BufferEncoding) => {
    refuse(path)
    return actual.promises.readFile(path, options)
  }
  return { ...actual, readFileSync, promises: { ...actual.promises, readFile } }
})

it('keeps the text and folder of a woken terminal whose metadata was locked for a moment', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-history-locked-meta-'))
  const manager = new HistoryManager(dir)
  try {
    await manager.openSession('tab', { cwd: '/start', cols: 80, rows: 24 })
    await manager.closeSession('tab', 0)

    lock.held = true
    await expect(fsPromises.readFile(join(dir, 'meta.json'), 'utf-8')).rejects.toThrow('busy')
    manager.reopenSession('tab')
    await manager.appendIncrements('tab', 1, [{ kind: 'output', data: 'typed after the wake' }])
    await manager.recordProbedCwd('tab', '/work')
    lock.held = false
    await manager.appendIncrements('tab', 2, [{ kind: 'output', data: ', and later' }])
    await manager.recordProbedCwd('tab', '/work')

    // A crash: nothing closes the session or the manager.
    const restored = await new HistoryReader(dir).detectColdRestore('tab')
    expect(restored?.snapshotAnsi).toContain('typed after the wake, and later')
    expect(restored?.cwd).toBe('/work')

    // The tab opens again in the same app before the lock lets the wake through.
    await manager.closeSession('tab', 0)
    lock.held = true
    manager.reopenSession('tab')
    lock.held = false
    await manager.freezeForRecovery('tab')
    expect(await new HistoryReader(dir).detectColdRestore('tab')).not.toBeNull()
  } finally {
    lock.held = false
    await manager.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})
