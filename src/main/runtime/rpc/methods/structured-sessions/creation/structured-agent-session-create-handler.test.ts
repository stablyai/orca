import { describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../../../core'
import { handleStructuredAgentSessionCreateSupport } from './structured-agent-session-create-handler'

type CreateSupportPlace = string | { repo: string }

function makeCreateSupportCtx(
  getCreateSupport: (place: CreateSupportPlace) => Promise<{ supported: boolean }> = async () => ({
    supported: true
  }),
  seedOptions: () => unknown = () => undefined
) {
  const assertWriters = vi.fn(async () => {})
  const assertFolder = vi.fn(async () => {})
  const getStructuredAgentSessionCreateSupport = vi.fn(getCreateSupport)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies caller and the four runtime methods read by handleStructuredAgentSessionCreateSupport.
  const ctx = {
    caller: { kind: 'desktop' },
    runtime: {
      getStructuredAgentSessionCreateSupport,
      assertStructuredAdoptionTerminalWritersExited: assertWriters,
      assertStructuredAdoptionFolder: assertFolder,
      structuredAgentSessionLaunchSeedOptions: vi.fn(seedOptions),
      openAgentSessionRecordStore: vi.fn(async () => ({}))
    }
  } as unknown as RpcContext
  return {
    ctx,
    assertWriters,
    assertFolder,
    getCreateSupport: getStructuredAgentSessionCreateSupport
  }
}

describe('handleStructuredAgentSessionCreateSupport', () => {
  it('declines resumeFrom with hostUnsupported when the agent has no transcript importer', async () => {
    const { ctx, assertWriters, assertFolder } = makeCreateSupportCtx()
    const reply = await handleStructuredAgentSessionCreateSupport(
      {
        worktree: 'id:wt-1',
        agent: 'cursor',
        resumeFrom: { providerSessionId: 'session-1' }
      },
      ctx
    )
    expect(reply).toEqual({ supported: false, reason: 'hostUnsupported' })
    expect(assertWriters).not.toHaveBeenCalled()
    expect(assertFolder).not.toHaveBeenCalled()
  })

  it('admits resumeFrom when the agent registers a transcript importer', async () => {
    const { ctx, assertWriters, assertFolder } = makeCreateSupportCtx()
    const reply = await handleStructuredAgentSessionCreateSupport(
      {
        worktree: 'id:wt-1',
        agent: 'copilot',
        resumeFrom: { providerSessionId: 'session-1' }
      },
      ctx
    )
    expect(reply).toEqual({ supported: true })
    expect(ctx.runtime.getStructuredAgentSessionCreateSupport).toHaveBeenCalledWith(
      'id:wt-1',
      'copilot',
      { resumesConversation: true }
    )
    expect(assertWriters).toHaveBeenCalledWith('copilot', 'session-1', undefined)
    expect(assertFolder).toHaveBeenCalledWith('id:wt-1', 'copilot', 'session-1')
  })

  it('falls back to repo-scoped createSupport when a path: selector is ambiguous without resumeFrom', async () => {
    const { ctx, getCreateSupport } = makeCreateSupportCtx(
      async (place) => {
        if (typeof place === 'string') {
          throw new Error('selector_ambiguous')
        }
        return { supported: true }
      },
      () => ({ model: 'gemini-4-neon' })
    )

    const reply = await handleStructuredAgentSessionCreateSupport(
      { worktree: 'path:/data/app/kn', agent: 'antigravity' },
      ctx
    )
    expect(reply).toEqual({ supported: true, seedOptions: { model: 'gemini-4-neon' } })
    expect(getCreateSupport).toHaveBeenNthCalledWith(1, 'path:/data/app/kn', 'antigravity', {
      resumesConversation: false
    })
    expect(getCreateSupport).toHaveBeenNthCalledWith(
      2,
      { repo: 'path:/data/app/kn' },
      'antigravity',
      { resumesConversation: false }
    )
  })

  it('forwards worktree to structuredAgentSessionLaunchSeedOptions only when not resuming (#73013)', async () => {
    const { ctx } = makeCreateSupportCtx(undefined, () => ({
      permissionMode: 'auto'
    }))

    await handleStructuredAgentSessionCreateSupport(
      { worktree: 'id:folder:bot-home-1', agent: 'claude' },
      ctx
    )
    expect(ctx.runtime.structuredAgentSessionLaunchSeedOptions).toHaveBeenLastCalledWith(
      'claude',
      'chat',
      'id:folder:bot-home-1'
    )

    await handleStructuredAgentSessionCreateSupport(
      {
        worktree: 'id:folder:bot-home-1',
        agent: 'copilot',
        resumeFrom: { providerSessionId: 'session-1' }
      },
      ctx
    )
    expect(ctx.runtime.structuredAgentSessionLaunchSeedOptions).toHaveBeenLastCalledWith(
      'copilot',
      'configured',
      undefined
    )
  })

  it.each([
    {
      name: 'resumeFrom',
      params: {
        worktree: 'path:/data/app/kn',
        agent: 'copilot' as const,
        resumeFrom: { providerSessionId: 'session-1' }
      },
      calls: 1
    },
    {
      name: 'a non-path selector',
      params: { worktree: 'name:kn', agent: 'antigravity' as const },
      calls: 1
    },
    {
      name: 'an unresolvable repo',
      params: { worktree: 'path:/missing/repo', agent: 'antigravity' as const },
      calls: 2
    }
  ])('preserves selector_ambiguous for $name', async ({ params, calls }) => {
    const { ctx, getCreateSupport } = makeCreateSupportCtx(async (place) => {
      throw new Error(typeof place === 'string' ? 'selector_ambiguous' : 'repo_not_found')
    })

    await expect(handleStructuredAgentSessionCreateSupport(params, ctx)).rejects.toThrow(
      'selector_ambiguous'
    )
    expect(getCreateSupport).toHaveBeenCalledTimes(calls)
  })
})
