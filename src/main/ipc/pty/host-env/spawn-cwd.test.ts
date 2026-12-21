import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Store } from '../../../persistence/loading-store/store'
import { resolvePtySpawnStartupCwd } from './spawn-cwd'

const taskRoot = path.resolve('/tmp/orca-task')
const anchorCheckout = path.join(taskRoot, 'meta')
const worktreeId = `repo-1::${anchorCheckout}`

function startCwd(store: Store, cwd: string | undefined): string | undefined {
  const resolved = resolvePtySpawnStartupCwd(store, worktreeId, cwd)
  return resolved && path.normalize(resolved)
}

function storeWithMembers(checkoutPaths: string[]): Store {
  const meta = {
    taskFolderRoot: taskRoot,
    taskFolderMembers: checkoutPaths.map((checkoutPath, index) => ({
      memberId: `m${index}`,
      displayName: `m${index}`,
      kind: 'git' as const,
      sourcePath: checkoutPath,
      checkoutPath,
      relativePath: path.relative(taskRoot, checkoutPath)
    }))
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolvePtySpawnStartupCwd only calls getWorktreeMetaForHost for a local task folder.
  return { getWorktreeMetaForHost: () => meta } as unknown as Store
}

describe('resolvePtySpawnStartupCwd for task folders', () => {
  it('starts in the task root when every member is a flat sibling of the anchor', () => {
    const store = storeWithMembers([anchorCheckout, path.join(taskRoot, 'api')])
    expect(startCwd(store, undefined)).toBe(taskRoot)
    expect(startCwd(store, anchorCheckout)).toBe(taskRoot)
  })

  it('keeps the anchor checkout as the start folder when a member is nested inside it', () => {
    const store = storeWithMembers([anchorCheckout, path.join(anchorCheckout, 'repos', 'api')])
    expect(startCwd(store, undefined)).toBe(anchorCheckout)
    expect(startCwd(store, anchorCheckout)).toBe(anchorCheckout)
    expect(startCwd(store, taskRoot)).toBe(anchorCheckout)
  })

  it('preserves an explicitly selected nested custom directory', () => {
    const store = storeWithMembers([anchorCheckout, path.join(anchorCheckout, 'repos', 'api')])
    const customCwd = path.join(anchorCheckout, 'custom')
    expect(startCwd(store, customCwd)).toBe(customCwd)
  })
})
