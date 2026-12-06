import { describe, expect, it } from 'vitest'
import { OrcaRuntimeWithGetTerminalInteractiveWait } from './terminal-interactive-wait'
import { resolveRemoteWorkspaceContext } from './active-worktree-context-fallback'

const PAIRED_HOST = 'runtime:gst-server'
const WORKTREE_ID = 'repo-1::/srv/scratch'
const store = {
  getWorktreeMetaForHost: () => ({ displayName: 'scratch' })
}

function resolveFocused(hostId: string | undefined, catalogHit: boolean) {
  const self = {
    store: {
      getWorkspaceSession: () => ({
        activeWorktreeId: WORKTREE_ID,
        activeWorkspaceExecutionHostId: hostId
      })
    },
    pairedWorkspaceContexts: null,
    resolveWorkspaceSelector: async () => {
      if (!catalogHit) {
        throw new Error('not in catalog')
      }
      return {
        id: WORKTREE_ID,
        git: { path: '/srv/scratch', branch: 'main' },
        displayName: 'scratch'
      }
    }
  }
  return OrcaRuntimeWithGetTerminalInteractiveWait.prototype.resolveActiveWorktreeContext.call(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads only the fields stubbed above.
    self as never
  )
}

describe('focused workspace context host', () => {
  it('carries the paired host when the catalog resolves the focused id', async () => {
    expect((await resolveFocused(PAIRED_HOST, true))?.executionHostId).toBe(PAIRED_HOST)
  })

  it('leaves a local or unstamped catalog hit without a host', async () => {
    expect(await resolveFocused('local', true)).not.toHaveProperty('executionHostId')
    expect(await resolveFocused(undefined, true)).not.toHaveProperty('executionHostId')
  })

  it('keeps the paired host on the stored fallback after a null or failed paired lookup', async () => {
    const nullLookup = { workspaceContext: async () => null }
    const throwingLookup = {
      workspaceContext: async () => {
        throw new Error('offline')
      }
    }
    for (const paired of [nullLookup, throwingLookup]) {
      const context = await resolveRemoteWorkspaceContext(store, paired, WORKTREE_ID, PAIRED_HOST)
      expect(context?.executionHostId).toBe(PAIRED_HOST)
    }
  })

  it('keeps an unresolvable stored row null', async () => {
    expect(await resolveRemoteWorkspaceContext(null, null, WORKTREE_ID, PAIRED_HOST)).toBeNull()
  })
})
