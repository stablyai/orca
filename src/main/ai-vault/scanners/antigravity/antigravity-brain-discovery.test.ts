import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as wslFs from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { discoverAntigravityBrainRoot } from './antigravity-brain-discovery'

const TIED_MS = Date.parse('2026-05-01T10:00:00.000Z')
const OLDER_MS = Date.parse('2026-04-30T10:00:00.000Z')
const NEWER_MS = Date.parse('2026-05-02T10:00:00.000Z')

describe('discoverAntigravityBrainRoot ordering and sibling invariants', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-agy-brain-'))
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('keeps recency-cap tie-breaking deterministic in listing order when concurrent visits finish out of order', async () => {
    const brainRoot = join(root, 'brain')
    const convIds = ['conv-a', 'conv-b', 'conv-c']
    const tiedDate = new Date(TIED_MS)
    for (const convId of convIds) {
      const logsDir = join(brainRoot, convId, '.system_generated', 'logs')
      await mkdir(logsDir, { recursive: true })
      const txPath = join(logsDir, 'transcript_full.jsonl')
      await writeFile(txPath, `{"conv":"${convId}"}\n`)
      await utimes(txPath, tiedDate, tiedDate)
    }

    const firstEntries = await wslFs.wslGatedReaddir(brainRoot, 'scan')
    const firstListedConv = firstEntries.find((e) => e.isDirectory())!.name
    const realLstat = wslFs.wslGatedLstat
    const otherFinished = new Set<string>()
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let gatedFirst = false
    vi.spyOn(wslFs, 'wslGatedLstat').mockImplementation(async (dirPath, ...rest) => {
      if (!gatedFirst && dirPath.endsWith(firstListedConv)) {
        gatedFirst = true
        await firstGate
      }
      const stat = await realLstat(dirPath, ...rest)
      for (const convId of convIds) {
        if (convId !== firstListedConv && dirPath.includes(convId) && dirPath.endsWith('logs')) {
          otherFinished.add(convId)
          if (otherFinished.size === convIds.length - 1) {
            releaseFirst()
          }
        }
      }
      return stat
    })

    const discovery = await discoverAntigravityBrainRoot({
      rootDir: brainRoot,
      limit: 1,
      keepScopeFiles: false,
      issues: [],
      options: {}
    })

    expect(discovery.files).toHaveLength(1)
    expect(discovery.files[0]!.path).toContain(firstListedConv)
    expect(discovery.antigravityConversationIds).toEqual(new Set(convIds))
  })

  it('restores the full/compact sibling dropped by a recency cap while preserving artifacts and all conversation IDs', async () => {
    const brainRoot = join(root, 'brain-capped')
    const winnerDir = join(brainRoot, 'conv-winner')
    const winnerLogs = join(winnerDir, '.system_generated', 'logs')
    const loserLogs = join(brainRoot, 'conv-loser', '.system_generated', 'logs')
    await Promise.all([
      mkdir(winnerLogs, { recursive: true }),
      mkdir(loserLogs, { recursive: true })
    ])

    const winnerArtifact = join(winnerDir, 'plan.md')
    const winnerFull = join(winnerLogs, 'transcript_full.jsonl')
    const winnerCompact = join(winnerLogs, 'transcript.jsonl')
    const loserFull = join(loserLogs, 'transcript_full.jsonl')
    await writeFile(winnerArtifact, '# Plan\n')
    await writeFile(winnerFull, '{"full":true}\n')
    await writeFile(winnerCompact, '{"compact":true}\n')
    await writeFile(loserFull, '{"loser":true}\n')

    await utimes(winnerFull, new Date(OLDER_MS), new Date(OLDER_MS))
    await utimes(winnerCompact, new Date(NEWER_MS), new Date(NEWER_MS))
    await utimes(loserFull, new Date(TIED_MS), new Date(TIED_MS))

    const discovery = await discoverAntigravityBrainRoot({
      rootDir: brainRoot,
      limit: 1,
      keepScopeFiles: false,
      issues: [],
      options: {}
    })

    expect(discovery.files.map((f) => f.path).sort()).toEqual([winnerCompact, winnerFull].sort())
    expect(discovery.antigravityArtifactPaths?.get(winnerDir)).toBe(winnerArtifact)
    expect(discovery.antigravityConversationIds).toEqual(new Set(['conv-winner', 'conv-loser']))
  })

  it('rejects a cached transcript replaced by a symlink even when logs mtime is restored', async () => {
    const brainRoot = join(root, 'brain-symlink')
    const convDir = join(brainRoot, 'conv-sym')
    const logsDir = join(convDir, '.system_generated', 'logs')
    await mkdir(logsDir, { recursive: true })
    const fullPath = join(logsDir, 'transcript_full.jsonl')
    await writeFile(fullPath, '{"safe":true}\n')
    const quietDate = new Date(TIED_MS)
    for (const p of [fullPath, logsDir, convDir, brainRoot]) {
      await utimes(p, quietDate, quietDate)
    }

    // Cold scan warms slotBrainCache with `transcript_full.jsonl` in logs.fileNames.
    const cold = await discoverAntigravityBrainRoot({
      rootDir: brainRoot,
      limit: 10,
      keepScopeFiles: false,
      issues: [],
      options: {}
    })
    expect(cold.files.map((f) => f.path)).toEqual([fullPath])

    // Simulate replacing the cached leaf with a symlink while keeping logs/ mtime unchanged.
    const realLstat = wslFs.wslGatedLstat
    vi.spyOn(wslFs, 'wslGatedLstat').mockImplementation(async (targetPath, ...rest) => {
      const st = await realLstat(targetPath, ...rest)
      if (targetPath === fullPath) {
        return Object.assign(Object.create(Object.getPrototypeOf(st)), st, {
          isSymbolicLink: () => true,
          isFile: () => false
        })
      }
      return st
    })

    const warm = await discoverAntigravityBrainRoot({
      rootDir: brainRoot,
      limit: 10,
      keepScopeFiles: false,
      issues: [],
      options: {}
    })
    expect(warm.files).toEqual([])
  })
})
