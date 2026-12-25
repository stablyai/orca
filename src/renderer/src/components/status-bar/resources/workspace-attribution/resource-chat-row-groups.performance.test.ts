import { describe, expect, it } from 'vitest'
import type { WorktreeMemory } from '../../../../../../shared/diagnostics/process-stats-types'
import type { MergeContext, RuntimeHostResourceSample } from './resource-usage-merge-types'
import { mergeSnapshotAndSessions } from './merge-snapshot-and-sessions'
import { createResourceMergeCache } from './resource-chat-row-groups'

function sample(path: string, memory: number, terminal = false): WorktreeMemory {
  return {
    worktreeId: `repo::${path}`,
    worktreeName: path,
    repoId: 'repo',
    repoName: 'repo',
    cpu: 1,
    memory,
    history: [memory],
    sessions: terminal ? [{ sessionId: `pty-${path}`, paneKey: null, pid: 7, cpu: 1, memory }] : [],
    chats: terminal
      ? undefined
      : [{ agentSessionId: `chat-${path}`, agent: 'claude', name: 'Chat', cpu: 1, memory }]
  }
}

// Catalog maps keep their identity between merges, as the panel's memoized inputs do.
const repoDisplayNameById = new Map<string, string>()
const repoConnectionIdById = new Map<string, string | null>()
const repoRuntimeHostIdById = new Map<string, string>()

function context(
  runtimeHostResources: RuntimeHostResourceSample[],
  tabsByWorktree: MergeContext['tabsByWorktree'] = {}
): MergeContext {
  return {
    tabsByWorktree,
    ptyIdsByTabId: {},
    workspaceSessionReady: true,
    repoDisplayNameById,
    repoConnectionIdById,
    repoRuntimeHostIdById,
    runtimeHostResources
  }
}

describe('Resource Manager chat row reuse', () => {
  // #69081: a shown server is sampled every 2 s; an unchanged chat-only workspace keeps its group and row.
  it("keeps a shown server's unchanged chat-only rows across samples and binding merges", () => {
    const cache = createResourceMergeCache()
    const server = (): RuntimeHostResourceSample => ({
      hostId: 'runtime:b',
      worktrees: [sample('/s', 10)]
    })
    const merge = (host: RuntimeHostResourceSample) =>
      mergeSnapshotAndSessions(null, [], context([host], {}), undefined, cache)[0]
    const sampled = server()
    const first = merge(sampled)
    expect(first.worktrees[0].chats?.map((chat) => chat.agentSessionId)).toEqual(['chat-/s'])
    for (const next of [merge(sampled), merge(server())]) {
      expect(next).toBe(first)
      expect(next.worktrees[0]).toBe(first.worktrees[0])
    }
  })
})
