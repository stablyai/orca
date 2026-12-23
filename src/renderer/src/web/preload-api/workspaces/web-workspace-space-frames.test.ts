import { describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  fitsWorkspaceSpaceSingleFrame,
  sliceWorkspaceSpaceAnalysisPage
} from '../../../../../shared/workspace-disk-space/workspace-space-analysis-page'
import { filterHostOwnedWorkspaceSpaceAnalysis } from '../../../../../shared/workspace-disk-space/workspace-space-host-scope'
import type { WorkspaceSpaceAnalysis } from '../../../../../shared/workspace-disk-space/workspace-space-types'
import {
  createPagedAnalysisAssembler,
  readAnalysisPageResponse,
  readAnalyzeStreamFrame,
  stampAnalysisOwner
} from './web-workspace-space-frames'

function sampleAnalysis(worktreeCount: number): WorkspaceSpaceAnalysis {
  const worktrees = Array.from({ length: worktreeCount }, (_, index) => ({
    worktreeId: `repo-1::/srv/repo/wt-${index}`,
    repoId: 'repo-1',
    repoDisplayName: 'orca',
    repoPath: '/srv/repo',
    displayName: `wt-${index}`,
    path: `/srv/repo/wt-${index}`,
    branch: `branch-${index}`,
    isMainWorktree: index === 0,
    isRemote: false,
    isSparse: false,
    canDelete: index !== 0,
    lastActivityAt: 1000 + index,
    status: 'ok' as const,
    error: null,
    scannedAt: 2000,
    sizeBytes: 1024,
    reclaimableBytes: index === 0 ? 0 : 1024,
    skippedEntryCount: 0,
    topLevelItems: [
      {
        name: `payload-${index}`,
        path: `/srv/repo/wt-${index}/payload-${index}`,
        kind: 'file' as const,
        sizeBytes: 1024
      }
    ],
    omittedTopLevelItemCount: 0,
    omittedTopLevelSizeBytes: 0
  }))
  return {
    scannedAt: 2000,
    totalSizeBytes: worktreeCount * 1024,
    reclaimableBytes: Math.max(0, worktreeCount - 1) * 1024,
    worktreeCount,
    scannedWorktreeCount: worktreeCount,
    unavailableWorktreeCount: 0,
    repos: [
      {
        repoId: 'repo-1',
        displayName: 'orca',
        path: '/srv/repo',
        isRemote: false,
        worktreeCount,
        scannedWorktreeCount: worktreeCount,
        unavailableWorktreeCount: 0,
        totalSizeBytes: worktreeCount * 1024,
        reclaimableBytes: Math.max(0, worktreeCount - 1) * 1024,
        error: null
      }
    ],
    worktrees
  }
}

describe('workspace-space pagination and ownership codecs', () => {
  it('round-trips a multi-page analysis cleanly within a tight byte budget', () => {
    const original = sampleAnalysis(6)
    expect(fitsWorkspaceSpaceSingleFrame(original, 1024)).toBe(false)
    expect(fitsWorkspaceSpaceSingleFrame(original, 64 * 1024)).toBe(true)

    const assembler = createPagedAnalysisAssembler()
    let repoOffset = 0
    let worktreeOffset = 0
    let pageCount = 0
    let assembled: WorkspaceSpaceAnalysis | null = null

    for (;;) {
      const rawPage = sliceWorkspaceSpaceAnalysisPage(original, {
        analysisId: 'analysis-1',
        repoOffset,
        worktreeOffset,
        maxBytes: 1600
      })
      const parsed = readAnalysisPageResponse({ empty: false, page: rawPage })
      expect(parsed?.empty).toBe(false)
      if (!parsed || parsed.empty) {
        throw new Error('Expected non-empty page')
      }
      pageCount += 1
      const step = assembler.push(parsed.page)
      expect('error' in step).toBe(false)
      if ('error' in step) {
        throw new Error('Unexpected assembler error')
      }
      if (step.done) {
        assembled = step.analysis
        break
      }
      repoOffset = step.nextRepoOffset
      worktreeOffset = step.nextWorktreeOffset
    }

    expect(pageCount).toBeGreaterThan(2)
    expect(assembled).toEqual(original)
  })

  it('rejects truncated, stalled, and mismatched pages', () => {
    const original = sampleAnalysis(2)
    const first = sliceWorkspaceSpaceAnalysisPage(original, {
      analysisId: 'analysis-1',
      repoOffset: 0,
      worktreeOffset: 0,
      maxBytes: 1200
    })
    expect(first.done).toBe(false)

    // Truncated final page (claims done before all worktrees arrived)
    const truncated = createPagedAnalysisAssembler()
    expect(truncated.push({ ...first, done: true })).toEqual({ error: true })

    // Stalled non-terminal page (0 rows added, done: false)
    const stalled = createPagedAnalysisAssembler()
    expect(
      stalled.push({
        ...first,
        repos: [],
        worktrees: [],
        nextRepoOffset: 0,
        nextWorktreeOffset: 0,
        done: false
      })
    ).toEqual({ error: true })

    // Malformed result-ready stream frame
    expect(readAnalyzeStreamFrame({ kind: 'result-ready', analysisId: '' })).toEqual({
      kind: 'invalid-result'
    })
  })

  it('compacts oversized individual worktree rows without double-counting synthetic Other', () => {
    const original = sampleAnalysis(1)
    original.worktrees[0].topLevelItems = [
      ...Array.from({ length: 23 }, (_, idx) => ({
        name: `very-long-directory-entry-name-${idx}-${'x'.repeat(80)}`,
        path: `/srv/repo/wt-0/very-long-directory-entry-name-${idx}-${'x'.repeat(80)}`,
        kind: 'directory' as const,
        sizeBytes: 100
      })),
      { name: 'Other', path: '', kind: 'other' as const, sizeBytes: 500 }
    ]
    original.worktrees[0].omittedTopLevelItemCount = 5
    original.worktrees[0].omittedTopLevelSizeBytes = 500
    const page = sliceWorkspaceSpaceAnalysisPage(original, {
      analysisId: 'analysis-oversized',
      repoOffset: 1,
      worktreeOffset: 0,
      maxBytes: 1800
    })
    expect(page.done).toBe(true)
    expect(page.worktrees).toHaveLength(1)
    const compacted = page.worktrees[0]
    expect(compacted.topLevelItems.length).toBeLessThan(23)
    expect(compacted.topLevelItems.length + compacted.omittedTopLevelItemCount).toBe(28)
    expect(compacted.omittedTopLevelSizeBytes).toBe(
      500 + (23 - compacted.topLevelItems.length) * 100
    )
    expect(new TextEncoder().encode(JSON.stringify(page)).byteLength).toBeLessThanOrEqual(1800)
  })

  it('stamps paired runtime ownership and filters host-owned rows cleanly', () => {
    const analysis = sampleAnalysis(2)
    const hostId = toRuntimeExecutionHostId('env-remote-1')
    const stamped = stampAnalysisOwner(analysis, hostId)

    expect(stamped.repos[0]?.executionHostId).toBe(hostId)
    expect(stamped.repos[0]?.isRemote).toBe(true)
    expect(stamped.worktrees[0]?.executionHostId).toBe(hostId)
    expect(stamped.worktrees[0]?.isRemote).toBe(true)

    const mixed: WorkspaceSpaceAnalysis = {
      ...analysis,
      repos: [...analysis.repos, ...stamped.repos],
      worktrees: [...analysis.worktrees, ...stamped.worktrees],
      worktreeCount: 4,
      scannedWorktreeCount: 4,
      totalSizeBytes: 4096,
      reclaimableBytes: 2048
    }
    const hostOnly = filterHostOwnedWorkspaceSpaceAnalysis(mixed)
    expect(hostOnly?.repos).toHaveLength(1)
    expect(hostOnly?.worktrees).toHaveLength(2)
    expect(hostOnly?.totalSizeBytes).toBe(2048)
    expect(hostOnly?.reclaimableBytes).toBe(1024)
  })
})
