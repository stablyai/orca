import { describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WslMovedProject } from '../../../../shared/wsl-move/wsl-moved-project'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { makeStructuredChatTab } from '../slices/tabs/tab-group.test-fixture'
import { canHideWslMovedEntry } from './wsl-moved-projects'
import { selectStableWslMovedTabs } from '@/components/wsl-move/wsl-moved-section-tabs'

const HOST = toRuntimeExecutionHostId('wsl-ubuntu')
const ENVIRONMENTS = [
  publicRuntimeEnvironment({
    id: 'wsl-ubuntu',
    orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 6768, remotePort: 6768 }
  })
]

function moved(id: string, kind: WslMovedProject['kind'] = 'repo'): WslMovedProject {
  return {
    kind,
    id,
    displayName: id,
    path: `\\\\wsl.localhost\\Ubuntu\\home\\dev\\${id}`,
    distro: 'Ubuntu'
  }
}

function hostRow(id: string, path = `/home/dev/${id}`, kind?: Repo['kind']): Repo {
  return {
    id,
    path,
    displayName: id,
    badgeColor: '#000',
    addedAt: 1,
    executionHostId: HOST,
    ...(kind ? { kind } : {})
  }
}

/** Counts reads of each row's path, the cost of a scan over the rows. */
function countPathReads(rows: Repo[]): () => number {
  let reads = 0
  for (const row of rows) {
    const { path } = row
    Object.defineProperty(row, 'path', {
      enumerable: true,
      get: () => {
        reads++
        return path
      }
    })
  }
  return () => reads
}

function catalog(repos: Repo[]) {
  return { repos, folderWorkspaces: [], projectGroups: [], runtimeEnvironments: ENVIRONMENTS }
}

describe('the moved section’s host-row lookup', () => {
  it('reads each row once for many moved entries, and not again for the same catalog', () => {
    const rows = Array.from({ length: 200 }, (_, index) => hostRow(`row-${index}`))
    const reads = countPathReads(rows)
    const hostCatalog = catalog(rows)
    const entries = Array.from({ length: 50 }, (_, index) => ({
      project: moved(`gone-${index}`),
      workspaces: []
    }))
    for (const entry of entries) {
      canHideWslMovedEntry(hostCatalog, entry)
    }
    // 50 × 200 = 10,000 reads when each entry scans every row.
    expect(reads()).toBeLessThanOrEqual(rows.length)
    const afterFirstPass = reads()
    // A tab change reuses the same catalog arrays, so nothing is rescanned.
    for (const entry of entries) {
      canHideWslMovedEntry({ ...hostCatalog }, entry)
    }
    expect(reads()).toBe(afterFirstPass)
  })

  // A replacement without Git lists the folder as a folder project; the Git project is not there.
  it('does not let a folder-kind row at the same path stand for a Git project', () => {
    const entry = { project: moved('p2'), workspaces: [] }
    expect(
      canHideWslMovedEntry(catalog([hostRow('new-id', '/home/dev/p2', 'folder')]), entry)
    ).toBe(false)
    expect(canHideWslMovedEntry(catalog([hostRow('new-id', '/home/dev/p2/')]), entry)).toBe(true)
  })
})

describe('the moved section’s tab input', () => {
  const projects = [moved('p1')]
  const movedKey = 'p1::/home/dev/p1'
  const movedTabs = [makeStructuredChatTab({ id: 'c1', worktreeId: movedKey, entityId: 's1' })]

  it('keeps the same object when only another workspace’s tabs change', () => {
    const first = selectStableWslMovedTabs(projects, { [movedKey]: movedTabs, 'other::/x': [] })
    const second = selectStableWslMovedTabs(projects, { [movedKey]: movedTabs, 'other::/x': [] })
    expect(second).toBe(first)
    const changed = selectStableWslMovedTabs(projects, {
      [movedKey]: [...movedTabs],
      'other::/x': []
    })
    expect(changed).not.toBe(first)
  })

  it('returns a new object when a project is added to or removed from the move journal', () => {
    const tabs = { [movedKey]: movedTabs }
    const before = selectStableWslMovedTabs(projects, tabs)
    const added = selectStableWslMovedTabs([...projects, moved('p9')], tabs)
    expect(added).not.toBe(before)
    expect(selectStableWslMovedTabs([], tabs)).toEqual({})
  })

  it('returns a new object without a moved workspace whose tabs went away', () => {
    const otherKey = 'p1::/home/dev/p1-b'
    const both = selectStableWslMovedTabs(projects, { [movedKey]: movedTabs, [otherKey]: [] })
    const one = selectStableWslMovedTabs(projects, { [movedKey]: movedTabs })
    expect(one).not.toBe(both)
    expect(Object.keys(one)).toEqual([movedKey])
  })
})
