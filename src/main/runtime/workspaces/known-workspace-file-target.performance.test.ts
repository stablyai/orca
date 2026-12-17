import { expect, it } from 'vitest'
import { partialRuntimeStore } from '../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../orca-runtime'

it('keeps cold plugin file lookups out of workspace discovery and git scans', () => {
  class ColdRuntime extends OrcaRuntimeService {
    scans = 0
    protected override async computeResolvedWorktrees() {
      this.scans++
      return super.computeResolvedWorktrees()
    }
  }
  const runtime = new ColdRuntime(partialRuntimeStore())
  expect(
    runtime.peekPublishedWorkspaceFileTarget({
      absolutePath: '/repo/file',
      executionHostId: 'local'
    })
  ).toBeNull()
  expect(
    runtime.peekPublishedWorkspaceFileTarget({
      workspaceId: 'identity:wt2:local:uuid-1',
      relativePath: 'file'
    })
  ).toBeNull()
  expect(runtime.scans).toBe(0)
})
