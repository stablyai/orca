import { expect, it, vi } from 'vitest'
import { WINDOWS_ONLY_AGENT_CLI_DIR } from '../../../codex-cli/windows-only-agent-cli'
import { WorktreeCreate } from '#shared/rpc-contract/workspaces/worktree-create-params'
import { trackTerminalSpawnDispatch } from '../../../agent-launch/agent-launch-not-started'
import {
  AgentLaunchExecutionError,
  agentLaunchReplayAnswer
} from '../../rpc/methods/agent-launch/agent-launch-execution-outcome'
import { launchFailureWithoutEffectsCode } from '../../rpc/methods/agent-launch/agent-launch-failure-code'
import { buildManagedWorktreeCreateArgs } from '../../rpc/methods/workspaces/worktree-create-args'
import { mapRuntimeError } from '../../rpc/responses/rpc-response'
import { WslHostWindowsOnlyAgentError } from '../../terminal/launch/wsl-host-agent-terminal-launch'
import { ManagedWorktreeCreation } from './managed-worktree-creation'
import { refuseWindowsOnlyCreateAgent } from './worktree-create-agent-refusal'

vi.mock('../../../wsl/filesystem/wsl-guest-windows-drive-path', async (original) => ({
  ...(await original<object>()),
  isWslHostOrcadProcessAsync: async () => true
}))
vi.mock('../../../codex-cli/command', async (original) => ({
  ...(await original<object>()),
  resolveGuestNativeAgentCommandAsync: async (name: string) =>
    `${WINDOWS_ONLY_AGENT_CLI_DIR}/${name}`
}))
vi.mock('../../../preflight/managed-agent-detection', async (original) => ({
  ...(await original<object>()),
  readInstalledManagedAgents: async () => []
}))

it('answers a create refused for a Windows-only agent with its reason, not an unknown launch', async () => {
  const forAgent = vi
    .fn()
    .mockRejectedValue(new WslHostWindowsOnlyAgentError('claude is installed only on Windows'))
  const host = {
    requireStore: () => ({ getSettings: () => ({}), getRepos: () => [] }),
    resolveRepo: async () => ({ id: 'repo', path: '/home/dev/app' }),
    getLifecycle: () => null
  }
  const creation = new ManagedWorktreeCreation(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a create refused before its workspace reads only these.
    ...([host, { forAgent }] as unknown as ConstructorParameters<typeof ManagedWorktreeCreation>)
  )
  const refused = await creation
    .create({ repoSelector: 'repo', name: 'app', startupAgent: 'claude' })
    .catch((error: unknown) => error)
  const code = launchFailureWithoutEffectsCode(
    refused,
    'create-worktree',
    trackTerminalSpawnDispatch()
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only a closed tab's answer reads the context.
  const context = {} as never
  const answer = agentLaunchReplayAnswer(new AgentLaunchExecutionError(refused, code), context)

  expect(mapRuntimeError('1', { runtimeId: 'host' }, answer)).toMatchObject({
    error: { code: 'agent_unconfigured', message: 'claude is installed only on Windows' }
  })
})

it('refuses a create whose agent the window starts later, and leaves the first terminal to the host', async () => {
  const args = buildManagedWorktreeCreateArgs(
    WorktreeCreate.parse({ repo: 'repo', name: 'app', agentStartedLater: 'claude' }),
    {}
  )
  // An agent named as the creator would make the host skip that terminal.
  expect(args.createdWithAgent).toBeUndefined()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only whether the repo is remote.
  const repo = { id: 'repo', path: '/home/dev/app' } as never
  const create = (disabledTuiAgents: 'claude'[]) =>
    refuseWindowsOnlyCreateAgent(Promise.resolve({}), args, repo, { disabledTuiAgents })

  await expect(create([])).rejects.toMatchObject({
    code: 'agent_unconfigured',
    message: expect.stringContaining('only on Windows')
  })
  await expect(create(['claude'])).resolves.toEqual({})
})

it('allows a copy with a distro command when the base agent is Windows-only', async () => {
  const args = buildManagedWorktreeCreateArgs(
    WorktreeCreate.parse({
      repo: 'repo',
      name: 'app',
      agentStartedLater: 'claude',
      startupSessionOptions: { agentCopy: 'claude.work' }
    }),
    {}
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the repo's remote status matters.
  const repo = { id: 'repo', path: '/home/dev/app' } as never
  const settings = {
    agentCopies: [
      { id: 'claude.work', agent: 'claude' as const, name: 'Work', command: '/opt/bin/claude' }
    ]
  }
  await expect(
    refuseWindowsOnlyCreateAgent(Promise.resolve({}), args, repo, settings)
  ).resolves.toEqual({})
})

it('refuses a deferred turned-off copy before creating the workspace', async () => {
  const settings = { agentCopies: [{ id: 'claude.off', name: 'Off', disabled: true }] }
  const host = { requireStore: () => ({ getSettings: () => settings }) }
  const creation = new ManagedWorktreeCreation(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refusal precedes repo resolution.
    ...([host] as unknown as ConstructorParameters<typeof ManagedWorktreeCreation>)
  )
  await expect(
    creation.create({
      repoSelector: 'repo',
      name: 'app',
      agentStartedLater: 'claude',
      startupSessionOptions: { agentCopy: 'claude.off' }
    })
  ).rejects.toMatchObject({
    code: 'agent_unconfigured',
    message: 'This agent copy is turned off.',
    data: { effectsApplied: false }
  })
})
