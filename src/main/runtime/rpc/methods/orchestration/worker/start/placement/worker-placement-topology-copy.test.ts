import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentCopy } from '../../../../../../../../shared/agent-launch/catalog/agent-copies'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../../../../../shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import type { AgentPermissionSettings } from '../../../../../../../../shared/agent-launch/permissions/tui-agent-permission-choice'
import type { AgentLaunchPreferences } from '../../../../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { createStructuredWorkerSession } from '../../../structured-workers/orchestration-structured-worker-session'
import type { CoordinatorChatPermission } from '../worker-chat-permission'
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

function startWorker(
  launchPreferences: AgentLaunchPreferences,
  {
    copy = QUICK_COPY,
    permissions,
    parentPermission
  }: {
    copy?: AgentCopy
    permissions?: AgentPermissionSettings
    parentPermission?: CoordinatorChatPermission
  } = {}
) {
  const settings = {
    agentLaunchChoices: { claude: { model: 'opus', options: { effort: 'high' } } },
    agentCopies: [copy],
    ...permissions
  }
  const runtime = { requireStore: () => ({ getSettings: () => settings }) }
  return createStructuredWorkerSessionForWorktree({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the structured seed path reads only the settings store; the session create is mocked.
    runtime: runtime as unknown as OrcaRuntimeService,
    worktreeId: 'wt',
    agent: 'claude',
    dispatchId: 'ctx_1',
    parentPermission,
    launchPreferences,
    effects: [],
    person: 'no-one'
  })
}

describe('createStructuredWorkerSessionForWorktree', () => {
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

  it.each<{
    name: string
    copy: AgentCopy
    permissions: AgentPermissionSettings
    expected: 'ask' | 'full-access'
  }>([
    {
      name: 'caps a copy with Ask under a cross-agent Full access parent',
      copy: { ...QUICK_COPY, permission: 'ask' },
      permissions: { agentPermissionDefault: 'full-access' },
      expected: 'ask'
    },
    {
      name: 'inherits Full access when the copy has no override and the base agent is Ask',
      copy: QUICK_COPY,
      permissions: {
        agentPermissionDefault: 'full-access',
        agentPermissionOverrides: { claude: 'ask' }
      },
      expected: 'full-access'
    }
  ])('$name', async ({ copy, permissions, expected }) => {
    await startWorker(
      { agentCopy: copy.id },
      { copy, permissions, parentPermission: { agent: 'codex', mode: 'full-access' } }
    )

    expect(
      vi.mocked(createStructuredWorkerSession).mock.lastCall?.[0].options?.[
        AGENT_CHAT_PERMISSION_MODE_OPTION_ID
      ]
    ).toBe(expected)
  })
})
