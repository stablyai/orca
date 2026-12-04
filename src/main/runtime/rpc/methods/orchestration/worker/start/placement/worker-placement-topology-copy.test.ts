import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentCopy } from '../../../../../../../../shared/agent-launch/catalog/agent-copies'
import { createStructuredWorkerSession } from '../../../structured-workers/orchestration-structured-worker-session'
import { createStructuredWorkerSessionForWorktree } from './worker-placement-topology'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'

vi.mock('../../../structured-workers/orchestration-structured-worker-session', () => ({
  createStructuredWorkerSession: vi.fn(async () => ({
    identity: { handle: 'term_w', sessionId: 'session_w' }
  }))
}))

const QUICK_COPY: AgentCopy = {
  id: 'claude.quick',
  name: 'Quick',
  agent: 'claude',
  choices: { model: 'opus', options: { effort: 'low' } }
}

function startWorker(launchPreferences: { model: string; agentCopy?: string }) {
  const settings = {
    agentLaunchChoices: { claude: { model: 'opus', options: { effort: 'high' } } },
    agentCopies: [QUICK_COPY]
  }
  const runtime = { requireStore: () => ({ getSettings: () => settings }) }
  return createStructuredWorkerSessionForWorktree({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the structured seed path reads only the settings store; the session create is mocked.
    runtime: runtime as unknown as OrcaRuntimeService,
    worktreeId: 'wt',
    agent: 'claude',
    dispatchId: 'ctx_1',
    parentPermission: undefined,
    launchPreferences,
    effects: [],
    person: 'no-one'
  })
}

describe('createStructuredWorkerSessionForWorktree with --model', () => {
  beforeEach(() => vi.mocked(createStructuredWorkerSession).mockClear())

  it("seeds a copy worker's effort from the copy, not from its base agent", async () => {
    await startWorker({ model: 'opus', agentCopy: 'claude.quick' })

    expect(vi.mocked(createStructuredWorkerSession).mock.calls[0]?.[0]).toMatchObject({
      options: { model: 'opus', effort: 'low' },
      agentCopy: 'claude.quick'
    })
  })

  it("seeds a built-in agent's worker from that agent's own effort", async () => {
    await startWorker({ model: 'opus' })

    expect(vi.mocked(createStructuredWorkerSession).mock.calls[0]?.[0]?.options).toMatchObject({
      model: 'opus',
      effort: 'high'
    })
  })
})
