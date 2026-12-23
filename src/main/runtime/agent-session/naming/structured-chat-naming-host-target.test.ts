import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { CommitMessageGenerationTarget } from '../../../text-generation/source-control-text-generation-types'
import type { CommitMessageAgentRuntimeTarget } from '../../../text-generation/execution/commit-message-agent-environment'
import { trackWslDistroSeenRunning } from '../../../wsl/discovery/wsl-distro-seen-running'
import { structuredChatNamingDeps } from './structured-chat-naming-runtime'

const h = vi.hoisted(() => {
  const state: {
    targets: CommitMessageGenerationTarget[]
    accountTargets: (CommitMessageAgentRuntimeTarget | undefined)[]
  } = { targets: [], accountTargets: [] }
  return state
})

vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => undefined
}))
// A recipe naming its own agent takes the source-control generation path, not the chat's agent.
vi.mock('../../../../shared/source-control/ai/source-control-ai-operation-policy', () => ({
  resolveSourceControlActionRecipe: () => ({ agentId: 'claude' })
}))
vi.mock('../../../text-generation/commit-message-text-generation', () => ({
  resolveCommitMessageSettings: () => ({ ok: true, params: { agentId: 'claude' } }),
  generateConversationNameFromContext: async (
    _context: unknown,
    _params: unknown,
    target: CommitMessageGenerationTarget
  ) => {
    h.targets.push(target)
    return { success: true, name: 'Fix login' }
  }
}))

describe('host chat naming', () => {
  it('names a host session on the host with the host account', async ({ onTestFinished }) => {
    // The fixture's WSL share is live regardless of which distros the test machine runs.
    const ubuntu = trackWslDistroSeenRunning('Ubuntu')
    onTestFinished(ubuntu.release)
    ubuntu.note()
    const deps = structuredChatNamingDeps(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these settings fall back to defaults
      () => ({ getSettings: () => ({}) }) as never,
      {
        resolveWorkspace: async () => ({
          path: '\\\\wsl.localhost\\Ubuntu\\home\\user\\repo',
          executionHostId: LOCAL_EXECUTION_HOST_ID
        }),
        resolveNamingEnvironment: async () => ({}),
        getAgentEnvResolvers: () => ({
          prepareForClaudeLaunch: async (target) => {
            h.accountTargets.push(target)
            return { configDir: '', envPatch: {}, provenance: 'test' }
          }
        }),
        workerTaskTitle: () => null,
        retitleOpenTab: () => {}
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: naming only warns
      { warn: vi.fn() } as never
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: naming reads only these record fields
    const record = {
      sessionId: 'chat-1',
      provider: 'claude',
      location: { workspaceId: 'repo-1::/repo', wslDistro: null }
    } as never

    expect(await deps.generate(record, 'the login button does nothing')).toEqual({
      name: 'Fix login'
    })
    expect(h.accountTargets).toEqual([{ runtime: 'host' }])
    expect(h.targets[0]).not.toHaveProperty('wslDistro')
  })
})
