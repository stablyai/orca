// Deterministic I/O & cache bounds for async archive-hook lookup during deletion (#44907).
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_ORCA_YAML_BYTES } from '../../shared/workspace-setup/orca-yaml-file-limit'
import type { WorkspaceHookOwner } from '../../shared/workspace-setup/hooks/workspace-hook-owner'
import type * as BoundedFileReader from '../../shared/file-content/node-bounded-file-reader'

const { boundedReadCounter, pauseNextRead } = vi.hoisted(() => {
  const pauseNextRead: { gate: Promise<void> | null } = { gate: null }
  return {
    boundedReadCounter: { count: 0 },
    pauseNextRead
  }
})

vi.mock('../../shared/file-content/node-bounded-file-reader', async (importOriginal) => {
  const actual = await importOriginal<typeof BoundedFileReader>()
  return {
    ...actual,
    readNodeFileWithinLimit: async (...args: Parameters<typeof actual.readNodeFileWithinLimit>) => {
      boundedReadCounter.count += 1
      const gate = pauseNextRead.gate
      if (gate) {
        pauseNextRead.gate = null
        await gate
      }
      return actual.readNodeFileWithinLimit(...args)
    }
  }
})

import { hasEffectiveArchiveScriptAsync } from './archive-hook-config-lookup'

let scratchDir = ''

function owner(
  path: string,
  hookSettings?: WorkspaceHookOwner['hookSettings']
): WorkspaceHookOwner {
  return {
    id: `repo:${path}`,
    path,
    displayName: 'repo',
    ...(hookSettings ? { hookSettings } : {})
  }
}

beforeEach(async () => {
  boundedReadCounter.count = 0
  scratchDir = await mkdtemp(join(tmpdir(), 'orca-archive-hook-perf-'))
})

afterEach(async () => {
  if (scratchDir) {
    await rm(scratchDir, { recursive: true, force: true })
  }
})

describe('hasEffectiveArchiveScriptAsync performance contracts', () => {
  it('reads unchanged orca.yaml once across N=10 and 10N=100 lookups, and invalidates on change', async () => {
    const repoPath = join(scratchDir, 'cached-repo')
    await mkdir(repoPath, { recursive: true })
    const yamlPath = join(repoPath, 'orca.yaml')
    await writeFile(yamlPath, 'scripts:\n  archive: echo cleanup\n')
    const target = owner(repoPath)

    for (let i = 0; i < 10; i += 1) {
      expect(await hasEffectiveArchiveScriptAsync(target)).toBe(true)
    }
    expect(boundedReadCounter.count).toBe(1)

    for (let i = 0; i < 100; i += 1) {
      expect(await hasEffectiveArchiveScriptAsync(target)).toBe(true)
    }
    expect(boundedReadCounter.count).toBe(1)

    // Mutate content and advance mtime to prove stat-fingerprint invalidation.
    await writeFile(yamlPath, 'scripts:\n  setup: echo setup-only\n')
    const future = new Date(2_000_000_000_000)
    await utimes(yamlPath, future, future)

    expect(await hasEffectiveArchiveScriptAsync(target)).toBe(false)
    expect(boundedReadCounter.count).toBe(2)

    for (let i = 0; i < 10; i += 1) {
      expect(await hasEffectiveArchiveScriptAsync(target)).toBe(false)
    }
    expect(boundedReadCounter.count).toBe(2)
  })

  it('skips file reads for absent YAML, oversized YAML, local-only policy, and run-both with local script', async () => {
    const absentRepo = join(scratchDir, 'absent-repo')
    await mkdir(absentRepo, { recursive: true })
    expect(await hasEffectiveArchiveScriptAsync(owner(absentRepo))).toBe(false)
    expect(boundedReadCounter.count).toBe(0)

    const oversizedRepo = join(scratchDir, 'oversized-repo')
    await mkdir(oversizedRepo, { recursive: true })
    await writeFile(
      join(oversizedRepo, 'orca.yaml'),
      `scripts:\n  archive: echo hi\n# ${'x'.repeat(MAX_ORCA_YAML_BYTES + 1024)}\n`
    )
    expect(await hasEffectiveArchiveScriptAsync(owner(oversizedRepo))).toBe(false)
    expect(boundedReadCounter.count).toBe(0)

    const localOnlyRepo = join(scratchDir, 'local-only-repo')
    await mkdir(localOnlyRepo, { recursive: true })
    await writeFile(join(localOnlyRepo, 'orca.yaml'), 'scripts:\n  archive: echo shared\n')
    expect(
      await hasEffectiveArchiveScriptAsync(
        owner(localOnlyRepo, {
          mode: 'auto',
          commandSourcePolicy: 'local-only',
          scripts: { setup: '', archive: '' }
        })
      )
    ).toBe(false)
    expect(
      await hasEffectiveArchiveScriptAsync(
        owner(localOnlyRepo, {
          mode: 'auto',
          commandSourcePolicy: 'local-only',
          scripts: { setup: '', archive: 'echo local' }
        })
      )
    ).toBe(true)
    expect(
      await hasEffectiveArchiveScriptAsync(
        owner(localOnlyRepo, {
          mode: 'auto',
          commandSourcePolicy: 'run-both',
          scripts: { setup: '', archive: 'echo local' }
        })
      )
    ).toBe(true)
    expect(boundedReadCounter.count).toBe(0)
  })

  it('bounds cache retention across >128 distinct repositories', async () => {
    const repoPaths: string[] = []
    for (let i = 0; i < 135; i += 1) {
      const repoPath = join(scratchDir, `repo-${i}`)
      await mkdir(repoPath, { recursive: true })
      await writeFile(join(repoPath, 'orca.yaml'), 'scripts:\n  archive: echo bounded\n')
      repoPaths.push(repoPath)
      expect(await hasEffectiveArchiveScriptAsync(owner(repoPath))).toBe(true)
    }
    expect(boundedReadCounter.count).toBe(135)

    // The newest entry is still cached; the oldest was evicted by the 128-entry cap.
    expect(await hasEffectiveArchiveScriptAsync(owner(repoPaths[134]))).toBe(true)
    expect(boundedReadCounter.count).toBe(135)

    expect(await hasEffectiveArchiveScriptAsync(owner(repoPaths[0]))).toBe(true)
    expect(boundedReadCounter.count).toBe(136)
  })

  it('deduplicates concurrent cold-miss reads for the same repository', async () => {
    const repoPath = join(scratchDir, 'concurrent-repo')
    await mkdir(repoPath, { recursive: true })
    await writeFile(join(repoPath, 'orca.yaml'), 'scripts:\n  archive: echo concurrent\n')
    const target = owner(repoPath)

    const results = await Promise.all(
      Array.from({ length: 20 }, () => hasEffectiveArchiveScriptAsync(target))
    )
    expect(results).toEqual(Array(20).fill(true))
    expect(boundedReadCounter.count).toBe(1)
  })

  it('detects saved local archive scripts without waking blocked filesystems, while skipping shared YAML reads', async () => {
    const blockedRepo = join(scratchDir, 'blocked-wsl-repo')
    await mkdir(blockedRepo, { recursive: true })
    await writeFile(join(blockedRepo, 'orca.yaml'), 'scripts:\n  archive: echo shared\n')
    const canReadFilesystem = vi.fn(async () => false)

    // Saved local script is resolved in memory without even consulting canReadFilesystem.
    expect(
      await hasEffectiveArchiveScriptAsync(
        owner(blockedRepo, {
          mode: 'auto',
          scripts: { setup: '', archive: 'echo local' }
        }),
        undefined,
        { canReadFilesystem }
      )
    ).toBe(true)
    expect(canReadFilesystem).not.toHaveBeenCalled()
    expect(boundedReadCounter.count).toBe(0)

    // Shared-only repo respects canReadFilesystem === false without reading disk.
    expect(
      await hasEffectiveArchiveScriptAsync(owner(blockedRepo), undefined, { canReadFilesystem })
    ).toBe(false)
    expect(canReadFilesystem).toHaveBeenCalledTimes(1)
    expect(boundedReadCounter.count).toBe(0)
  })

  it('starts a new load when orca.yaml changes while an earlier read is still in flight', async () => {
    const repoPath = join(scratchDir, 'in-flight-change-repo')
    await mkdir(repoPath, { recursive: true })
    const yamlPath = join(repoPath, 'orca.yaml')
    await writeFile(yamlPath, 'scripts:\n  setup: echo v1\n')
    const target = owner(repoPath)

    let releaseFirstRead!: () => void
    pauseNextRead.gate = new Promise<void>((resolve) => {
      releaseFirstRead = resolve
    })
    const firstLookup = hasEffectiveArchiveScriptAsync(target)
    await vi.waitFor(() => {
      expect(boundedReadCounter.count).toBe(1)
    })

    // Update file and mtime while the first read is paused; second lookup must not join v1.
    await writeFile(yamlPath, 'scripts:\n  archive: echo v2\n')
    const later = new Date(2_100_000_000_000)
    await utimes(yamlPath, later, later)

    const secondResult = await hasEffectiveArchiveScriptAsync(target)
    expect(secondResult).toBe(true)
    expect(boundedReadCounter.count).toBe(2)

    releaseFirstRead()
    await firstLookup
  })
})
