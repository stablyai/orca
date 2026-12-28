// @vitest-environment happy-dom

import { expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { AGENT_SESSION_HOST_AUTHORITY_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { buildAiVaultResumeLaunchForWorktree } from './ai-vault-resume-command'
import { launchAiVaultSessionInNewTab } from './launch-ai-vault-session'

type Call = { method: string; params?: Record<string, unknown> }

const OLD_HOST_SETTINGS = {
  agentCmdOverrides: { claude: 'claude-host' },
  agentDefaultArgs: { claude: '--host-arg' },
  agentDefaultEnv: { claude: { OWNER: 'host' } }
}

async function resumeOn(
  environmentId: string,
  host: { capabilities: string[]; settings: Record<string, unknown> }
): Promise<Call> {
  const calls: Call[] = []
  const reply = (method: string): unknown => {
    switch (method) {
      case 'status.get':
        return {
          runtimeId: environmentId,
          runtimeProtocolVersion: 3,
          minCompatibleRuntimeClientVersion: 2,
          hostPlatform: 'linux',
          graphStatus: 'ready',
          capabilities: host.capabilities
        }
      case 'settings.get':
        return { settings: host.settings }
      case 'terminal.ensureAgentSession':
        return { terminal: { tabId: 'tab', leafId: null } }
      case 'session.tabs.createTerminal':
        return { tab: { id: 'tab', leafId: null } }
      default:
        return { tabs: [] }
    }
  }
  const call = vi.fn(async ({ method, params }: Call) => {
    calls.push({ method, params })
    return { id: '1', ok: true, result: reply(method), _meta: { runtimeId: environmentId } }
  })
  Object.assign(window, { api: { ...window.api, runtimeEnvironments: { call } } })
  const worktreeId = `repo::/${environmentId}`
  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/home/me'),
      agentCmdOverrides: { claude: 'claude-client' },
      agentDefaultArgs: { claude: '--client-arg' },
      agentDefaultEnv: { claude: { OWNER: 'client' } },
      agentPermissionDefault: 'full-access'
    },
    worktreesByRepo: {
      repo: [
        makeWorktree({
          id: worktreeId,
          repoId: 'repo',
          path: `/${environmentId}`,
          hostId: `runtime:${environmentId}`
        })
      ]
    }
  })
  const launch = launchAiVaultSessionInNewTab({
    agent: 'claude',
    worktreeId,
    ...buildAiVaultResumeLaunchForWorktree({
      state: useAppStore.getState(),
      worktreeId,
      session: {
        agent: 'claude',
        sessionId: 'saved-1',
        cwd: null,
        codexHome: null,
        executionHostId: `runtime:${environmentId}`,
        resumeCommand: "claude --resume 'saved-1'"
      },
      commandOverride: 'claude-client'
    })
  })
  await (launch.tabId === null ? launch.runtimeLaunch : null)
  const started = calls.filter(
    ({ method }) => method === 'terminal.ensureAgentSession' || method.endsWith('createTerminal')
  )
  expect(started).toHaveLength(1)
  expect(JSON.stringify(started)).not.toMatch(/client-arg|claude-client|"client"|dangerously/)
  return started[0]!
}

it('resumes on a paired host with that host’s launch settings, never this client’s', async () => {
  const current = await resumeOn('current', {
    capabilities: [AGENT_SESSION_HOST_AUTHORITY_RUNTIME_CAPABILITY],
    settings: {}
  })
  expect(current.method).toBe('terminal.ensureAgentSession')
  expect(current.params).not.toHaveProperty('agentArgs')

  const older = await resumeOn('older', { capabilities: [], settings: OLD_HOST_SETTINGS })
  expect(older.method).toBe('session.tabs.createTerminal')
  expect(older.params).toMatchObject({
    command: "claude-host '--host-arg' '--resume' 'saved-1'",
    env: { OWNER: 'host' }
  })

  const oldest = await resumeOn('oldest', { capabilities: [], settings: {} })
  expect(oldest.params?.command).toBe("claude '--resume' 'saved-1'")
})
