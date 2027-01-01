import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { reconcileDeferredClaudeTokenMaxima } from './deferred-token-maxima'
import { normalizeClaudeUsageSourceFiles } from './persisted-projection-validation'
import { readClaudeUsageSourceCache, writeClaudeUsageSourceCache } from './persisted-source-cache'
import {
  decodeClaudeUsagePersistedFile,
  encodeClaudeUsagePersistedFiles
} from './persisted-token-columns'
import { scanClaudeUsageFiles } from './scanner'
import { readClaudeUsageJson } from './source-cache-compression'
import { listClaudeTranscriptFiles } from './transcript-file-discovery'
import { createClaudeUsageTokenCheckpoint } from './transcript-token-checkpoint'
import type { ClaudeUsagePersistedFile } from './types'
import { getUsageWorktreeFingerprint } from '../usage/worktree-attribution/usage-worktree-refs'

vi.mock('./transcript-file-discovery', () => ({ listClaudeTranscriptFiles: vi.fn() }))

const SOURCE_DOMAIN = 'claude-usage-sources-v1'

let directory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-claude-lazy-columns-'))
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(directory, { recursive: true, force: true })
})

const turn = (sessionId: string, id: number, inputTokens: number, outputTokens = 1) =>
  `${JSON.stringify({
    type: 'assistant',
    sessionId,
    timestamp: '2026-10-09T12:00:00.000Z',
    cwd: join(directory, 'wt'),
    requestId: `request-${id}`,
    message: {
      id: `message-${id}`,
      model: 'claude-sonnet-4-6',
      usage: { input_tokens: inputTokens, output_tokens: outputTokens }
    }
  })}\n`

const largeTranscript = (sessionId: string, firstId: number, firstOutput = 10) =>
  turn(sessionId, firstId, 2, firstOutput) +
  Array.from({ length: 70 }, (_, offset) =>
    turn(sessionId, firstId + offset + 1, 1, offset + 1)
  ).join('')

function eagerDecode(file: ClaudeUsagePersistedFile): ClaudeUsagePersistedFile {
  const iterator = decodeClaudeUsagePersistedFile(file)
  while (true) {
    const next = iterator.next()
    if (next.done) {
      return next.value
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function resumeStateRecord(file: ClaudeUsagePersistedFile): Record<string, unknown> {
  const state: unknown = file.parseResumeState
  if (!isRecord(state)) {
    throw new Error('Expected object parseResumeState')
  }
  return state
}

function ownedTokenColumnsOf(file: ClaudeUsagePersistedFile): unknown[] {
  const columns = resumeStateRecord(file).ownedTokenColumns
  if (!Array.isArray(columns)) {
    throw new Error('Expected ownedTokenColumns array')
  }
  return columns
}

function columnArrayAt(file: ClaudeUsagePersistedFile, index: number): unknown[] {
  const column = ownedTokenColumnsOf(file)[index]
  if (!Array.isArray(column)) {
    throw new Error(`Expected array column at index ${index}`)
  }
  return column
}

function isPacked(file: ClaudeUsagePersistedFile): boolean {
  const state = resumeStateRecord(file)
  return (
    state.tokenCodecVersion === 1 &&
    Array.isArray(state.ownedTokenColumns) &&
    !('ownedTokenMaxima' in state)
  )
}

function isDecoded(file: ClaudeUsagePersistedFile): boolean {
  const state = resumeStateRecord(file)
  return (
    Array.isArray(state.ownedTokenMaxima) &&
    !('tokenCodecVersion' in state) &&
    !('ownedTokenColumns' in state)
  )
}

function clonePacked(file: ClaudeUsagePersistedFile): ClaudeUsagePersistedFile {
  return structuredClone(file)
}

function makeRef(worktreePath: string) {
  const rows = [{ worktreeId: 'repo::wt', path: worktreePath, displayName: 'wt' }]
  return {
    rows,
    ref: {
      path: join(directory, 'sources.json'),
      schemaVersion: 7,
      worktreeFingerprint: getUsageWorktreeFingerprint(new Map([['repo', rows]]))
    }
  }
}

async function readRawSources(ref: {
  path: string
  schemaVersion: number
  worktreeFingerprint: string | null
}) {
  const loaded = await readClaudeUsageJson<{
    usageIntegrity?: string
    schemaVersion: number
    worktreeFingerprint: string | null
    sources: ClaudeUsagePersistedFile[]
  }>(ref, SOURCE_DOMAIN)
  expect(loaded.verified).toBe(true)
  return loaded.parsed.sources
}

it('keeps verified packed source files packed during validation while rejecting malformed columns', async () => {
  const filePath = join(directory, 'a-packed.jsonl')
  await writeFile(filePath, largeTranscript('lead', 1, 10))
  vi.mocked(listClaudeTranscriptFiles).mockResolvedValue([filePath])
  const { rows, ref } = makeRef(join(directory, 'wt'))

  const first = await scanClaudeUsageFiles(
    rows.map((row) => ({ repoId: 'repo', ...row })),
    [],
    undefined,
    []
  )
  await writeClaudeUsageSourceCache(ref, first.processedFiles)

  const rawVerified = await readRawSources(ref)
  expect(rawVerified).toHaveLength(1)
  expect(isPacked(rawVerified[0])).toBe(true)

  const verifiedNormalized = normalizeClaudeUsageSourceFiles(rawVerified, new WeakSet(rawVerified))
  expect(verifiedNormalized.invalidated).toBe(false)
  expect(verifiedNormalized.processedFiles).toHaveLength(1)
  expect(verifiedNormalized.processedFiles[0]).toBe(rawVerified[0])
  expect(isPacked(verifiedNormalized.processedFiles[0])).toBe(true)
  expect(verifiedNormalized.resumable.has(verifiedNormalized.processedFiles[0])).toBe(true)

  const cached = await readClaudeUsageSourceCache(ref)
  expect(cached.unchangedSourceCache?.sources).toHaveLength(1)
  expect(isPacked(cached.unchangedSourceCache!.sources[0])).toBe(true)

  // Unverified packed files must still decode and run full projection validation.
  const rawUnverified = await readRawSources(ref)
  const unverifiedNormalized = normalizeClaudeUsageSourceFiles(rawUnverified)
  expect(unverifiedNormalized.invalidated).toBe(false)
  expect(isDecoded(unverifiedNormalized.processedFiles[0])).toBe(true)

  const tamperedUnverified = clonePacked(rawVerified[0])
  tamperedUnverified.sessions[0].totalOutputTokens += 1
  const tamperedResult = normalizeClaudeUsageSourceFiles([tamperedUnverified])
  expect(tamperedResult.invalidated).toBe(true)
  expect(tamperedResult.processedFiles).toEqual([])

  // Malformed headers, lengths, scalars, and array elements in verified packed files must fail validation.
  const invalidVerifiedCases: {
    label: string
    mutate: (file: ClaudeUsagePersistedFile) => void
  }[] = [
    { label: 'short column', mutate: (file) => void columnArrayAt(file, 1).pop() },
    { label: 'overlong column', mutate: (file) => void columnArrayAt(file, 1).push(0) },
    {
      label: 'unsupported tokenCodecVersion',
      mutate: (file) => {
        resumeStateRecord(file).tokenCodecVersion = 2
      }
    },
    {
      label: 'missing tokenCodecVersion',
      mutate: (file) => {
        delete resumeStateRecord(file).tokenCodecVersion
      }
    },
    {
      label: 'dual-field checkpoint',
      mutate: (file) => {
        resumeStateRecord(file).ownedTokenMaxima = []
      }
    },
    { label: 'wrong column count', mutate: (file) => void ownedTokenColumnsOf(file).pop() },
    {
      label: 'invalid scalar route index',
      mutate: (file) => {
        ownedTokenColumnsOf(file)[5] = -1
      }
    },
    {
      label: 'invalid scalar token',
      mutate: (file) => {
        ownedTokenColumnsOf(file)[0] = 'bad'
      }
    },
    {
      label: 'bad array token element',
      mutate: (file) => {
        columnArrayAt(file, 1)[file.ownedDedupeKeys.length - 1] = 'invalid'
      }
    },
    {
      label: 'bad array route index',
      mutate: (file) => {
        const projections = resumeStateRecord(file).projections
        if (!Array.isArray(projections)) {
          throw new Error('Expected projections array')
        }
        ownedTokenColumnsOf(file)[5] = Array.from(
          { length: file.ownedDedupeKeys.length },
          (_, index) => (index === file.ownedDedupeKeys.length - 1 ? projections.length : 0)
        )
      }
    }
  ]
  for (const testCase of invalidVerifiedCases) {
    const malformed = clonePacked(rawVerified[0])
    testCase.mutate(malformed)
    const result = normalizeClaudeUsageSourceFiles([malformed], new WeakSet([malformed]))
    expect(result.invalidated, testCase.label).toBe(true)
    expect(result.processedFiles, testCase.label).toEqual([])
  }
})

it('decodes packed token columns lazily only for files that resume parsing or reconcile deferred maxima', async () => {
  const untouchedPath = join(directory, 'a-untouched.jsonl')
  const resumedPath = join(directory, 'b-resumed.jsonl')
  const noIncreaseOwnerPath = join(directory, 'c-owner-same.jsonl')
  const increaseOwnerPath = join(directory, 'd-owner-grow.jsonl')
  const duplicatePath = join(directory, 'e-duplicate.jsonl')

  await writeFile(untouchedPath, largeTranscript('untouched', 1, 10))
  await writeFile(resumedPath, largeTranscript('resumed', 100, 10))
  await writeFile(noIncreaseOwnerPath, largeTranscript('same-owner', 200, 20))
  await writeFile(increaseOwnerPath, largeTranscript('grow-owner', 300, 10))
  await writeFile(duplicatePath, turn('dup', 200, 2, 15) + turn('dup', 300, 2, 10))

  const allPaths = [
    untouchedPath,
    resumedPath,
    noIncreaseOwnerPath,
    increaseOwnerPath,
    duplicatePath
  ]
  vi.mocked(listClaudeTranscriptFiles).mockResolvedValue(allPaths)
  const { rows, ref } = makeRef(join(directory, 'wt'))
  const worktrees = rows.map((row) => ({ repoId: 'repo', ...row }))

  const first = await scanClaudeUsageFiles(worktrees, [], undefined, [])
  await writeClaudeUsageSourceCache(ref, first.processedFiles)

  const cached = await readClaudeUsageSourceCache(ref)
  const cachedByPath = new Map(cached.sources.map((file) => [file.path, file]))
  expect(isPacked(cachedByPath.get(untouchedPath)!)).toBe(true)
  expect(isPacked(cachedByPath.get(resumedPath)!)).toBe(true)
  expect(isPacked(cachedByPath.get(noIncreaseOwnerPath)!)).toBe(true)
  expect(isPacked(cachedByPath.get(increaseOwnerPath)!)).toBe(true)

  // Already-packed files pass through encodeClaudeUsagePersistedFiles without re-encoding.
  const encodedUntouched = encodeClaudeUsagePersistedFiles([cachedByPath.get(untouchedPath)!])[0]
  if (!isRecord(encodedUntouched) || typeof encodedUntouched.toJSON !== 'function') {
    throw new Error('Expected toJSON wrapper')
  }
  expect(encodedUntouched.toJSON()).toBe(cachedByPath.get(untouchedPath))

  // Direct checkpointing on a packed file matches an eagerly decoded file.
  const packedForCheckpoint = clonePacked(cachedByPath.get(resumedPath)!)
  const eagerForCheckpoint = eagerDecode(clonePacked(packedForCheckpoint))
  const lazyCheckpoint = createClaudeUsageTokenCheckpoint(packedForCheckpoint)
  const eagerCheckpoint = createClaudeUsageTokenCheckpoint(eagerForCheckpoint)
  expect(lazyCheckpoint.ownedDedupeKeys).toEqual(eagerCheckpoint.ownedDedupeKeys)
  expect(lazyCheckpoint.find(lazyCheckpoint.ownedDedupeKeys[0])).toEqual(
    eagerCheckpoint.find(eagerCheckpoint.ownedDedupeKeys[0])
  )
  expect(lazyCheckpoint.finish()).toEqual(eagerCheckpoint.finish())

  // Direct reconciliation: corrupt packed owners must fail fast instead of dropping updates or clearing pending flags.
  const corruptCases: {
    label: string
    expectedError: string
    nonIncreasing?: boolean
    mutate: (owner: ClaudeUsagePersistedFile) => void
  }[] = [
    {
      label: 'mismatched array length',
      expectedError: 'Saved Claude usage token column does not match its ownership keys.',
      mutate: (owner) => {
        columnArrayAt(owner, 1).pop()
      }
    },
    {
      label: 'dual-field checkpoint',
      expectedError: 'Saved Claude usage token codec is invalid or unsupported.',
      mutate: (owner) => {
        resumeStateRecord(owner).ownedTokenMaxima = []
      }
    },
    {
      label: 'missing projectionIntegrity',
      expectedError: 'Saved Claude usage token codec is invalid or unsupported.',
      nonIncreasing: true,
      mutate: (owner) => {
        delete resumeStateRecord(owner).projectionIntegrity
      }
    },
    {
      label: 'empty ownedDedupeKeys with invalid scalar column',
      expectedError: 'Saved Claude usage token column contains an invalid maximum.',
      mutate: (owner) => {
        owner.ownedDedupeKeys = []
        const columns = ownedTokenColumnsOf(owner)
        columns[0] = 'invalid'
        for (let index = 1; index < columns.length; index++) {
          if (Array.isArray(columns[index])) {
            columns[index] = index === 5 ? null : 0
          }
        }
      }
    },
    {
      label: 'bad column-1 token element with column-0 increase',
      expectedError: 'Saved Claude usage token column contains an invalid maximum.',
      mutate: (owner) => {
        columnArrayAt(owner, 1)[0] = 'invalid'
      }
    }
  ]
  for (const testCase of corruptCases) {
    const malformedOwner = clonePacked(cachedByPath.get(noIncreaseOwnerPath)!)
    const targetKey = malformedOwner.ownedDedupeKeys[0]
    malformedOwner.deferredReconcilePending = true
    testCase.mutate(malformedOwner)
    const malformedMap = new Map<string, ClaudeUsagePersistedFile>([
      [malformedOwner.path, malformedOwner],
      [
        duplicatePath,
        {
          ...cachedByPath.get(duplicatePath)!,
          deferredTokenMaxima: [
            testCase.nonIncreasing ? [targetKey, 0, 0, 0, 0, 0] : [targetKey, 9999, 0, 0, 0, 0]
          ]
        }
      ]
    ])
    await expect(
      reconcileDeferredClaudeTokenMaxima({
        projections: malformedMap,
        ownerByKey: new Map([[targetKey, malformedOwner.path]]),
        dirtyPaths: new Set([duplicatePath, malformedOwner.path]),
        dirtyFullReadOwners: new Set(),
        reprojectSmallOwner: async () => 'failed'
      }),
      testCase.label
    ).rejects.toThrow(testCase.expectedError)
    expect(malformedMap.get(malformedOwner.path)?.deferredReconcilePending, testCase.label).toBe(
      true
    )
  }

  // Unpacked owners with mismatched ownedTokenMaxima length are left untouched.
  const mismatchedDecoded = eagerDecode(clonePacked(cachedByPath.get(noIncreaseOwnerPath)!))
  mismatchedDecoded.parseResumeState?.ownedTokenMaxima.push([0, 0, 0, 0, 0, 0])
  const mismatchedKey = mismatchedDecoded.ownedDedupeKeys[0]
  const mismatchedMap = new Map<string, ClaudeUsagePersistedFile>([
    [mismatchedDecoded.path, mismatchedDecoded],
    [
      duplicatePath,
      {
        ...cachedByPath.get(duplicatePath)!,
        deferredTokenMaxima: [[mismatchedKey, 9999, 9999, 0, 0, 0]]
      }
    ]
  ])
  await reconcileDeferredClaudeTokenMaxima({
    projections: mismatchedMap,
    ownerByKey: new Map([[mismatchedKey, mismatchedDecoded.path]]),
    dirtyPaths: new Set([duplicatePath]),
    dirtyFullReadOwners: new Set(),
    reprojectSmallOwner: async () => 'failed'
  })
  expect(mismatchedMap.get(mismatchedDecoded.path)).toBe(mismatchedDecoded)

  // Rescan with 1 resumed file and 1 dirty duplicate (equal output for c, strict increase for d).
  await writeFile(resumedPath, largeTranscript('resumed', 100, 10) + turn('resumed', 199, 3, 5))
  await writeFile(duplicatePath, turn('dup', 200, 2, 20) + turn('dup', 300, 2, 3080))

  const eagerSources = cached.sources.map((file) => eagerDecode(clonePacked(file)))
  const eagerSecond = await scanClaudeUsageFiles(worktrees, eagerSources, undefined, [])

  const lazySecond = await scanClaudeUsageFiles(
    worktrees,
    cached.sources,
    undefined,
    [],
    cached.verifiedSources
  )
  const lazyByPath = new Map(lazySecond.processedFiles.map((file) => [file.path, file]))
  const eagerByPath = new Map(eagerSecond.processedFiles.map((file) => [file.path, file]))

  expect(lazyByPath.get(untouchedPath)).toBe(cachedByPath.get(untouchedPath))
  expect(isPacked(lazyByPath.get(untouchedPath)!)).toBe(true)

  expect(lazyByPath.get(noIncreaseOwnerPath)).toBe(cachedByPath.get(noIncreaseOwnerPath))
  expect(isPacked(lazyByPath.get(noIncreaseOwnerPath)!)).toBe(true)

  expect(isDecoded(lazyByPath.get(resumedPath)!)).toBe(true)
  expect(isDecoded(lazyByPath.get(increaseOwnerPath)!)).toBe(true)

  expect(lazySecond.sessions).toEqual(eagerSecond.sessions)
  expect(lazySecond.dailyAggregates).toEqual(eagerSecond.dailyAggregates)
  expect(lazyByPath.get(resumedPath)?.parseResumeState).toEqual(
    eagerByPath.get(resumedPath)?.parseResumeState
  )
  expect(lazyByPath.get(increaseOwnerPath)?.parseResumeState).toEqual(
    eagerByPath.get(increaseOwnerPath)?.parseResumeState
  )

  const normalizedAfterScan = normalizeClaudeUsageSourceFiles(lazySecond.processedFiles)
  expect(normalizedAfterScan.invalidated).toBe(false)

  await writeClaudeUsageSourceCache(ref, lazySecond.processedFiles)
  const reloaded = await readClaudeUsageSourceCache(ref)
  expect(reloaded.sources).toHaveLength(allPaths.length)
  expect(reloaded.unchangedSourceCache?.sources).toHaveLength(allPaths.length)
})
