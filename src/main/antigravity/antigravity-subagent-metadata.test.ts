import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  antigravitySubagentMetadataPath,
  antigravitySubagentsDirPath
} from './antigravity-brain-paths'
import { readAntigravitySubagentKilled } from './antigravity-subagent-metadata'

const tempDirs: string[] = []

afterEach(() => {
  vi.useRealTimers()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Antigravity subagent kill record', () => {
  it('rereads a same-size kill rewrite that kept the mtime of the cached read until the mtime ages', async () => {
    const brainDir = mkdtempSync(join(tmpdir(), 'orca-agy-subagent-meta-'))
    tempDirs.push(brainDir)
    const rootId = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d'
    const childId = '9a0b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d'
    const metaPath = antigravitySubagentMetadataPath(brainDir, rootId, childId)
    mkdirSync(antigravitySubagentsDirPath(brainDir, rootId), { recursive: true })
    // Roles differ by one character so the ALIVE and KILLED records have the same size.
    const record = (state: string, role: string): string =>
      JSON.stringify({ conversationId: childId, subagentDescriptor: { role }, state })
    const alive = record('SUBAGENT_STATE_ALIVE', 'monitors')
    const killed = record('SUBAGENT_STATE_KILLED', 'monitor')
    expect(alive.length).toBe(killed.length)
    // Whole-millisecond mtimes survive the utimes round trip exactly.
    const pinMtime = (mtimeMs: number): void =>
      utimesSync(metaPath, new Date(mtimeMs), new Date(mtimeMs))
    const tick = 1_800_000_000_000
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(tick)

    writeFileSync(metaPath, alive)
    pinMtime(tick)
    const first = await readAntigravitySubagentKilled(brainDir, rootId, childId)
    expect(first.killed).toBe(false)

    // One coarse timestamp tick: the kill rewrite keeps both the size and the mtime.
    writeFileSync(metaPath, killed)
    pinMtime(tick)
    expect(statSync(metaPath).size).toBe(first.stat?.size)
    const afterKill = await readAntigravitySubagentKilled(brainDir, rootId, childId, first.stat)
    expect(afterKill.killed).toBe(true)
    const repeat = await readAntigravitySubagentKilled(brainDir, rootId, childId, afterKill.stat)
    expect(repeat).toEqual({ killed: true, stat: afterKill.stat })

    // Once the mtime is older than any timestamp granularity, the cache drops its hash and keeps the flag.
    vi.setSystemTime(tick + 60_000)
    const aged = await readAntigravitySubagentKilled(brainDir, rootId, childId, afterKill.stat)
    expect(aged.killed).toBe(true)
    expect(aged.stat?.contentHash).toBeUndefined()
    expect(aged.stat?.killed).toBe(true)

    // A settled entry is trusted from stat alone, without reading the file.
    writeFileSync(metaPath, alive)
    pinMtime(tick)
    const settled = await readAntigravitySubagentKilled(brainDir, rootId, childId, aged.stat)
    expect(settled).toEqual({ killed: true, stat: aged.stat })
  })
})
