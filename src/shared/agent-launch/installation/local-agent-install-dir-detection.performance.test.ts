// Guards #52823: bot offer cards ask a computer for its agents, which reaches this fallback; its
// install-folder walk must not block the process the check runs in.
import type * as Fs from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

const syncReads = vi.hoisted(() => ({ count: 0 }))

vi.mock('node:fs', async (importActual) => {
  const actual = await importActual<typeof Fs>()
  const counted =
    <A extends unknown[], R>(read: (...args: A) => R) =>
    (...args: A): R => {
      syncReads.count += 1
      return read(...args)
    }
  return {
    ...actual,
    statSync: counted(actual.statSync),
    accessSync: counted(actual.accessSync),
    readdirSync: counted(actual.readdirSync),
    readFileSync: counted(actual.readFileSync)
  }
})

describe('the install-folder fallback of agent detection', () => {
  it('makes no synchronous filesystem reads', async () => {
    const { detectCommandsInInstallDirs } = await import('./local-agent-install-dir-detection')
    syncReads.count = 0
    const found = await detectCommandsInInstallDirs(
      ['orca-perf-contract-missing-a', 'orca-perf-contract-missing-b'],
      undefined,
      { skipPathSearch: true }
    )
    expect(found.size).toBe(0)
    expect(syncReads.count).toBe(0)
  })
})
