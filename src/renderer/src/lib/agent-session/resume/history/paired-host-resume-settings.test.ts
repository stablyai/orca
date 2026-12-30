// @vitest-environment happy-dom

import { expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { AGENT_SESSION_HOST_AUTHORITY_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { AiVaultResumeCommandSession } from '#shared/ai-vault/resume/ai-vault-resume-startup'
import { buildAiVaultResumeStartupForWorktree } from './ai-vault-resume-command'
import { launchAiVaultSessionInNewTab } from './launch-ai-vault-session'

type Call = { method: string; params?: Record<string, unknown> }

const CLIENT_SETTINGS = {
  ...getDefaultSettings('/home/me'),
  agentCmdOverrides: { claude: 'claude-client', antigravity: 'agy-client' },
  agentDefaultArgs: { claude: '--client-arg', antigravity: '--client-arg' },
  agentDefaultEnv: { claude: { OWNER: 'client' }, antigravity: { OWNER: 'client' } },
  agentPermissionDefault: 'full-access' as const
}
const SCANNED = "cd '/repo/pkg' && claude --resume 'saved-1'"

async function resumeOn(
  environmentId: string,
  capabilities: string[],
  source: Pick<AiVaultResumeCommandSession, 'agent' | 'filePath' | 'resumeCommand'> = {
    agent: 'claude',
    resumeCommand: SCANNED
  }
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
          capabilities
        }
      case 'terminal.ensureAgentSession':
      case 'terminal.createAgentSession':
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
    settings: CLIENT_SETTINGS,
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
    agent: source.agent,
    worktreeId,
    ...buildAiVaultResumeStartupForWorktree({
      state: useAppStore.getState(),
      worktreeId,
      session: {
        ...source,
        sessionId: 'saved-1',
        cwd: '/repo/pkg',
        codexHome: null,
        executionHostId: `runtime:${environmentId}`
      },
      commandOverride: CLIENT_SETTINGS.agentCmdOverrides.claude
    })
  })
  await (launch.tabId === null ? launch.runtimeLaunch : null)
  const started = calls.filter(
    ({ method }) => method.endsWith('AgentSession') || method.endsWith('createTerminal')
  )
  expect(started).toHaveLength(1)
  expect(JSON.stringify(started)).not.toMatch(/client-arg|-client|"client"|dangerously/)
  return started[0]!
}

it('resumes on a paired host without this client’s command, arguments, environment or permission', async () => {
  const current = await resumeOn('current', [AGENT_SESSION_HOST_AUTHORITY_RUNTIME_CAPABILITY])
  expect(current.method).toBe('terminal.ensureAgentSession')
  expect(current.params).not.toHaveProperty('agentArgs')

  const older = await resumeOn('older', [])
  expect(older.method).toBe('session.tabs.createTerminal')
  expect(older.params?.command).toBe(SCANNED)

  const filePath = '/home/me/.gemini/antigravity-ide/brain/saved-1/transcript.jsonl'
  const reference = await resumeOn('reference', [AGENT_SESSION_HOST_AUTHORITY_RUNTIME_CAPABILITY], {
    agent: 'antigravity',
    filePath
  })
  expect(reference.method).toBe('terminal.createAgentSession')
  expect(reference.params).not.toHaveProperty('agentArgs')
  expect(reference.params?.prompt).toContain(filePath)
})

it('keeps this computer’s settings for its own session while a paired copy is selected', () => {
  useAppStore.setState({
    settings: CLIENT_SETTINGS,
    activeWorktreeId: 'repo::/shared',
    activeWorkspaceExecutionHostId: 'runtime:current',
    worktreesByRepo: {
      repo: (['local', 'runtime:current'] as const).map((hostId) =>
        makeWorktree({ id: 'repo::/shared', repoId: 'repo', path: '/shared', hostId })
      )
    }
  })
  const { command, env } = buildAiVaultResumeStartupForWorktree({
    state: useAppStore.getState(),
    worktreeId: 'repo::/shared',
    session: {
      agent: 'claude',
      sessionId: 'mine',
      cwd: null,
      codexHome: null,
      executionHostId: 'local'
    },
    commandOverride: CLIENT_SETTINGS.agentCmdOverrides.claude
  })
  expect(command).toMatch(/^claude-client .*--client-arg/)
  expect(env).toMatchObject({ OWNER: 'client' })
})
