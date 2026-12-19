import { expect, it } from 'vitest'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import {
  hasWorkspaceCleanupWork,
  listEnabledWorkspaceCleanupRules
} from './workspace-cleanup-rules-state'

// #71920 walked the visible catalog and consulted fenced SSH journals twice at startup.
it('leaves journal visibility and the full rule baseline to runner startup', () => {
  let visibilityReads = 0
  let policies = 0
  const repos = Array.from({ length: 100 }, (_, index) => ({
    id: String(index),
    path: '',
    displayName: '',
    badgeColor: '',
    addedAt: 0,
    get workspaceCleanupPolicy() {
      policies++
      return undefined
    }
  }))
  const store = partialRuntimeStore({
    getRepos: () => repos,
    getSshTargets: () => {
      visibilityReads++
      return []
    }
  })
  expect(hasWorkspaceCleanupWork(store)).toBe(true)
  expect(policies).toBe(1)
  expect(visibilityReads).toBe(0)

  repos.shift()
  expect(listEnabledWorkspaceCleanupRules(store).size).toBe(99)
  expect(visibilityReads).toBe(1)
})
