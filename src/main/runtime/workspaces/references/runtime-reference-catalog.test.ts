import { describe, expect, it, vi } from 'vitest'
import {
  listWarmedReferenceWorkspaces,
  selectWarmedReferenceWorkspace
} from './runtime-reference-catalog'

const store = {
  getRepos: () => [],
  getProjectGroups: () => [],
  getAllWorktreeMeta: () => ({}),
  getAllWorktreeMetaForHost: () => ({})
}

function listing(cached: [] | undefined) {
  return { cached: () => cached, scan: vi.fn(async () => []) }
}

describe('reference worktree scans', () => {
  it('lists a warm cache without scanning', async () => {
    const warm = listing([])
    await listWarmedReferenceWorkspaces(store, warm)
    expect(warm.scan).not.toHaveBeenCalled()
  })

  it('scans a cold cache once even when the selector misses', async () => {
    const cold = listing(undefined)
    await expect(selectWarmedReferenceWorkspace(store, cold, 'name:missing')).rejects.toThrow(
      'selector_not_found'
    )
    expect(cold.scan).toHaveBeenCalledOnce()
  })

  it('rescans a warm cache once only when the selector misses', async () => {
    const warm = listing([])
    await expect(selectWarmedReferenceWorkspace(store, warm, 'name:missing')).rejects.toThrow(
      'selector_not_found'
    )
    expect(warm.scan).toHaveBeenCalledOnce()
  })
})
