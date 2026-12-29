import { describe, expect, it, vi } from 'vitest'
import { isAgentSessionRefusalError } from '#shared/agent-session/failures/agent-session-wire-refusals'
import { prepareStructuredAgentSessionCreateForWorktree } from './structured-agent-session-create'

type PrepareArgs = Parameters<typeof prepareStructuredAgentSessionCreateForWorktree>[0]

const settings = {
  agentCopies: [
    { id: 'claude.source', name: 'Source', agent: 'claude' as const },
    { id: 'claude.other', name: 'Other', agent: 'claude' as const }
  ]
}

/** A fork of a chat that ran as `claude.source`; resolving it copies the source, and returns its copy. */
function forkArgs(agentCopy?: string): PrepareArgs & { copied: string[] } {
  const source = { sessionId: 'source', agentCopy: 'claude.source' }
  const store = { getOperationRow: vi.fn(() => null), getRecord: vi.fn(() => source) }
  const host = { deps: { store, agents: {} } }
  const copied: string[] = []
  const resolve = vi.fn(async () => {
    copied.push(source.sessionId)
    return {
      location: { workspaceId: 'ws-1' },
      provider: 'claude',
      agent: 'claude',
      agentCopy: 'claude.source'
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only what a fork's prepare reads.
  return {
    runtime: {
      parts: {
        host: { requireStore: () => ({ getSettings: () => settings }) },
        chatHost: {
          resolveStructuredAgentSessionCreateIntent: resolve
        }
      }
    },
    ensureHost: vi.fn(async () => host),
    envelope: { sessionId: 'new', clientOperationId: 'op-1', payloadFingerprint: 'fp' },
    worktree: 'id:wt-1',
    agent: 'claude',
    caller: { callerKey: 'desktop' },
    forkFrom: { sessionId: 'source', throughItemId: 'item-1' },
    atRest: true,
    ...(agentCopy ? { agentCopy } : {}),
    copied
  } as unknown as PrepareArgs & { copied: string[] }
}

describe('prepareStructuredAgentSessionCreateForWorktree fork copy', () => {
  it("runs a fork as its source's copy", async () => {
    const plain = await prepareStructuredAgentSessionCreateForWorktree(forkArgs())
    const named = await prepareStructuredAgentSessionCreateForWorktree(forkArgs('claude.source'))
    expect(plain.attachParams.agentCopy).toBe('claude.source')
    expect(named.attachParams.agentCopy).toBe('claude.source')
  })

  it("refuses a fork that names a copy other than its source's before the source is copied", async () => {
    const args = forkArgs('claude.other')
    const caught = await prepareStructuredAgentSessionCreateForWorktree(args).catch(
      (error: unknown) => error
    )
    expect(isAgentSessionRefusalError(caught)).toBe(true)
    expect(args.copied).toEqual([])
  })
})
