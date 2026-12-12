import { describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../../../core'
import { handleStructuredAgentSessionCreateSupport } from './structured-agent-session-create-handler'

function makeCreateSupportCtx(supported = true) {
  const assertWriters = vi.fn(async () => {})
  const assertFolder = vi.fn(async () => {})
  const seedOptions = vi.fn(() => undefined)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies caller and the four runtime methods read by handleStructuredAgentSessionCreateSupport.
  const ctx = {
    caller: { kind: 'desktop' },
    runtime: {
      getStructuredAgentSessionCreateSupport: vi.fn(async () => ({ supported })),
      assertStructuredAdoptionTerminalWritersExited: assertWriters,
      assertStructuredAdoptionFolder: assertFolder,
      structuredAgentSessionLaunchSeedOptions: seedOptions
    }
  } as unknown as RpcContext
  return { ctx, assertWriters, assertFolder }
}

describe('handleStructuredAgentSessionCreateSupport', () => {
  it('declines resumeFrom with hostUnsupported when the agent has no transcript importer', async () => {
    const { ctx, assertWriters, assertFolder } = makeCreateSupportCtx(true)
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
    const { ctx, assertWriters, assertFolder } = makeCreateSupportCtx(true)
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
})
