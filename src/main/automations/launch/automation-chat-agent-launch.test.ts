import { expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { worktreeCreateRepoSelector } from '../../runtime/rpc/methods/workspaces/worktree-create-args'
import { WorkspaceSelectorLookup } from '../../runtime/workspaces/workspace-selector-lookup'
import { launchAutomationChatAgent, terminalFallbackOptions } from './automation-chat-agent-launch'

const launch = vi.hoisted(() => vi.fn())
vi.mock('../../runtime/rpc/methods/agent-launch/agent-launch', () => ({
  launchAgentOnHost: launch
}))

it("opens a Codex terminal fallback in Ask when an automation asks for Don't ask", () => {
  const settings = { agentPermissionDefault: 'full-access' as const }
  expect(terminalFallbackOptions('codex', 'dont-ask', settings)).toEqual({ permissionMode: 'ask' })
  expect(terminalFallbackOptions('codex', 'ask', settings)).toEqual({ permissionMode: 'ask' })
  expect(terminalFallbackOptions('claude', 'dont-ask', settings)).toEqual({
    permissionMode: 'dont-ask'
  })
})

it("creates a chat run's workspace on the run's host when two hosts share a repo id", async () => {
  const local: Repo = { id: 'r1', path: '/repo', displayName: 'a', badgeColor: '#fff', addedAt: 1 }
  const remote: Repo = { ...local, path: '/srv/repo', connectionId: 'box' }
  launch.mockRejectedValue(new Error('stop after the request'))
  vi.spyOn(console, 'error').mockImplementation(() => {})

  await expect(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fresh launch that fails reads only these
    launchAutomationChatAgent({ parts: { host: {} } } as unknown as OrcaRuntimeService, {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields a new_per_run chat launch reads
      automation: {
        id: 'a1',
        agentId: 'claude',
        prompt: 'Check',
        workspaceMode: 'new_per_run'
      } as unknown as Parameters<typeof launchAutomationChatAgent>[1]['automation'],
      run: { id: 'run-1', title: 'Check', scheduledFor: 0, createdAt: 0 },
      target: { ok: true, cwd: remote.path, repo: remote },
      runs: [],
      gate: {
        open: () => true,
        check: () => {},
        accept: () => {},
        signal: new AbortController().signal
      }
    })
  ).rejects.toThrow()

  const lookup = new WorkspaceSelectorLookup(
    {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: repo selection reads only getRepos
      getStore: () => ({ getRepos: () => [local, remote] }) as never,
      validateExplicitWorktreeId: () => null,
      listResolvedWorktrees: async () => []
    },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: never read by findRegisteredRepo
    null as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: never read by findRegisteredRepo
    null as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: never read by findRegisteredRepo
    null as never
  )
  const { create } = launch.mock.calls[0][0].target
  const selector = worktreeCreateRepoSelector(create)
  expect(
    lookup.findRegisteredRepo(
      typeof selector === 'string' ? selector : selector.selector,
      typeof selector === 'string' ? undefined : selector.hostId
    )
  ).toBe(remote)
})
