// Deterministic I/O & cache bounds for async archive-hook lookup during deletion (#44907).
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_ORCA_YAML_BYTES } from '../../shared/workspace-setup/orca-yaml-file-limit'
import type { WorkspaceHookOwner } from '../../shared/workspace-setup/hooks/workspace-hook-owner'
import type * as BoundedFileReader from '../../shared/file-content/node-bounded-file-reader'

const { reads, pauseNext } = vi.hoisted(() => {
  const pauseNext: { gate: Promise<void> | null } = { gate: null }
  return { reads: { count: 0 }, pauseNext }
})

vi.mock('../../shared/file-content/node-bounded-file-reader', async (importOriginal) => {
  const actual = await importOriginal<typeof BoundedFileReader>()
  return {
    ...actual,
    readNodeFileWithinLimit: async (...args: Parameters<typeof actual.readNodeFileWithinLimit>) => {
      reads.count += 1
      const gate = pauseNext.gate
      pauseNext.gate = null
      await gate
      return actual.readNodeFileWithinLimit(...args)
    }
  }
})

import { hasEffectiveArchiveScriptAsync } from './archive-hook-config-lookup'

let scratchDir = ''
type HookSettings = NonNullable<WorkspaceHookOwner['hookSettings']>
type CheckOpts = Parameters<typeof hasEffectiveArchiveScriptAsync>[2]
const check = (path: string, hookSettings?: HookSettings, opts?: CheckOpts) =>
  hasEffectiveArchiveScriptAsync(
    { id: `r:${path}`, path, displayName: 'r', ...(hookSettings ? { hookSettings } : {}) },
    undefined,
    opts
  )
const hs = (archive: string, policy?: HookSettings['commandSourcePolicy']): HookSettings => ({
  mode: 'auto',
  ...(policy ? { commandSourcePolicy: policy } : {}),
  scripts: { setup: '', archive }
})
const makeRepo = async (name: string, yaml?: string) => {
  const p = join(scratchDir, name)
  await mkdir(p, { recursive: true })
  if (yaml !== undefined) {
    await writeFile(join(p, 'orca.yaml'), yaml)
  }
  return p
}

beforeEach(async () => {
  reads.count = 0
  scratchDir = await mkdtemp(join(tmpdir(), 'orca-archive-hook-perf-'))
})
afterEach(() => rm(scratchDir, { recursive: true, force: true }))

describe('hasEffectiveArchiveScriptAsync performance contracts', () => {
  it('reads unchanged orca.yaml once across N=10 and 10N=100 lookups, and invalidates on change', async () => {
    const p = await makeRepo('cached', 'scripts:\n  archive: echo cleanup\n')
    for (let i = 0; i < 110; i += 1) {
      expect(await check(p)).toBe(true)
    }
    expect(reads.count).toBe(1)

    await writeFile(join(p, 'orca.yaml'), 'scripts:\n  setup: echo setup-only\n')
    await utimes(join(p, 'orca.yaml'), new Date(2e12), new Date(2e12))
    for (let i = 0; i < 10; i += 1) {
      expect(await check(p)).toBe(false)
    }
    expect(reads.count).toBe(2)
  })

  it('reads orca.yaml once when a stranded local-only policy has no local script, then caches (#73383)', async () => {
    const stranded = await makeRepo('stranded', 'scripts:\n  archive: echo shared\n')
    for (let i = 0; i < 110; i += 1) {
      expect(await check(stranded, hs('', 'local-only'))).toBe(true)
    }
    expect(reads.count).toBe(1)
  })

  it('skips file reads for absent, oversized, local-only, run-both-local, and blocked filesystems', async () => {
    const absent = await makeRepo('absent')
    const pad = 'x'.repeat(MAX_ORCA_YAML_BYTES + 1024)
    const oversized = await makeRepo('oversized', `scripts:\n  archive: echo hi\n# ${pad}\n`)
    const shared = await makeRepo('shared', 'scripts:\n  archive: echo shared\n')
    const canReadFilesystem = vi.fn(async () => false)

    const results = await Promise.all([
      check(absent),
      check(oversized),
      check(shared, hs('echo local', 'local-only')),
      check(shared, hs('echo local', 'run-both')),
      check(shared, hs('echo local'), { canReadFilesystem })
    ])
    expect(results).toEqual([false, false, true, true, true])
    expect(canReadFilesystem).not.toHaveBeenCalled()
    expect(await check(shared, undefined, { canReadFilesystem })).toBe(false)
    expect(canReadFilesystem).toHaveBeenCalledTimes(1)
    expect(reads.count).toBe(0)
  })

  it('bounds cache retention across >128 distinct repositories', async () => {
    const paths: string[] = []
    for (let i = 0; i < 135; i += 1) {
      const p = await makeRepo(`repo-${i}`, 'scripts:\n  archive: echo bounded\n')
      paths.push(p)
      expect(await check(p)).toBe(true)
    }
    expect([reads.count, await check(paths[134]), reads.count]).toEqual([135, true, 135])
    expect([await check(paths[0]), reads.count]).toEqual([true, 136])
  })

  it('deduplicates concurrent cold misses and isolates edits arriving mid-read', async () => {
    const c = await makeRepo('concurrent', 'scripts:\n  archive: echo concurrent\n')
    expect(await Promise.all(Array.from({ length: 20 }, () => check(c)))).toEqual(
      Array(20).fill(true)
    )
    expect(reads.count).toBe(1)

    const p = await makeRepo('in-flight', 'scripts:\n  setup: echo v1\n')
    const gate = Promise.withResolvers<void>()
    pauseNext.gate = gate.promise
    const first = check(p)
    await vi.waitFor(() => expect(reads.count).toBe(2))
    await writeFile(join(p, 'orca.yaml'), 'scripts:\n  archive: echo v2\n')
    await utimes(join(p, 'orca.yaml'), new Date(2.1e12), new Date(2.1e12))
    expect(await check(p)).toBe(true)
    expect(reads.count).toBe(3)
    gate.resolve()
    await first
  })
})
