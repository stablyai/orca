import { beforeEach, describe, expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { bareCommandAbsentFromSpawnPath } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import type * as CommandResolution from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import {
  resolveHostStructuredAgentCreateSupport,
  structuredAgentLaunchAdmission
} from './structured-agent-launch-support'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'

vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runProcess: vi.fn()
}))
vi.mock(
  '../../../native-chat/agent-launch/structured-agent-command-resolution',
  async (importOriginal) => {
    const original = await importOriginal<typeof CommandResolution>()
    return {
      ...original,
      bareCommandAbsentFromSpawnPath: vi.fn(original.bareCommandAbsentFromSpawnPath)
    }
  }
)
vi.mock('../environment/structured-agent-shell-environment', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveHostAgentBaseEnvironment: async () => ({ PATH: '', HOME: '/nonexistent-home' }),
  refreshHostAgentBaseEnvironmentAfterMiss: async () => {}
}))

const runtime = { requireStore: () => ({ getSettings: () => ({}) }) }

function admit(agent: string) {
  return structuredAgentLaunchAdmission(agent, async () => process.cwd(), runtime, true)
}

describe('structuredAgentLaunchAdmission', () => {
  beforeEach(() => {
    vi.mocked(runProcess).mockReset()
  })

  it('admits a missing CLI where its start offers Install', async () => {
    expect(await admit('qwen-code')).toEqual({ supported: true })
    expect(runProcess).not.toHaveBeenCalled()
  })

  it('refuses a missing CLI to a resume or a launch with no chat tab, so each keeps its terminal', async () => {
    const support = (options: {
      resumesConversation?: boolean
      requireInstalledChatProgram?: boolean
    }) =>
      resolveHostStructuredAgentCreateSupport({
        agent: 'qwen-code',
        workspacePath: async () => process.cwd(),
        location: {
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          wslDistro: null,
          workspaceId: 'wt-1',
          workspaceKind: 'git-worktree'
        },
        runtime,
        ...options
      })
    expect(await support({ resumesConversation: true })).toEqual({
      supported: false,
      reason: 'agent'
    })
    expect(await support({ requireInstalledChatProgram: true })).toEqual({
      supported: false,
      reason: 'agent'
    })
    expect(await support({})).toEqual({ supported: true })
  })

  it('refuses a missing CLI with no install command, so an OpenCode 2 resume falls back', async () => {
    expect(await admit('opencode2')).toEqual({ supported: false })
    expect(runProcess).not.toHaveBeenCalled()
  })

  it('refuses a too-old release and names the version chats need', async () => {
    vi.mocked(bareCommandAbsentFromSpawnPath).mockResolvedValueOnce(false)
    vi.mocked(runProcess).mockResolvedValueOnce({
      code: 0,
      signal: null,
      stdout: '0.15.0\n',
      stderr: '',
      timedOut: false,
      outputTruncated: false
    })
    expect(await admit('qwen-code')).toEqual({
      supported: false,
      installation: { agent: 'qwen-code', installedVersion: '0.15.0', minimumVersion: '0.16.0' }
    })
  })
})
