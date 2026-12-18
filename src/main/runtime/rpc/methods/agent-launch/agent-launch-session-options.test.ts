import { describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../../core'
import { agentLaunchSurfaceFactory } from './agent-launch-surfaces'
import { agentLaunchWorkspaceFactory } from './agent-launch-worktree-creation'
import { resolveAgentStartupPlanInputs } from '../../../../../shared/agent-launch/startup/agent-startup-plan-inputs'
import { buildAgentStartupPlan } from '../../../../../shared/agent-launch/startup/tui-agent-startup'
import type { AgentLaunchPreferences } from '../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { prepareOpenCodeModelStartupInputs } from '../../../../opencode/model-launch/opencode-model-startup-plan'

type SentLaunch = {
  sessionOptions?: Record<string, string>
  launchPreferences?: AgentLaunchPreferences
}

// The terminal create's own choice (runtime-agent-terminal-startup.ts): full options, else the
// preferences as options.
function hostSessionOptions(sent: SentLaunch): Record<string, string> | undefined {
  if (sent.sessionOptions) {
    return sent.sessionOptions
  }
  const preferences = sent.launchPreferences
  return preferences
    ? {
        ...(preferences.model ? { model: preferences.model } : {}),
        ...(preferences.effort ? { effort: preferences.effort } : {}),
        ...(preferences.mode ? { mode: preferences.mode } : {})
      }
    : undefined
}

type LaunchSettings = Parameters<typeof resolveAgentStartupPlanInputs>[0]['settings']

function launchCommand(
  sessionOptions: Record<string, string> | undefined,
  agent: 'claude' | 'codex' = 'claude',
  settings: LaunchSettings = {}
): string {
  const plan = buildAgentStartupPlan({
    ...resolveAgentStartupPlanInputs({
      agent,
      settings,
      platform: 'darwin',
      isRemote: false,
      shell: undefined,
      sessionOptions
    }),
    prompt: '',
    allowEmptyPromptLaunch: true
  })
  return plan?.launchCommand ?? ''
}

async function terminalLeg(options: Record<string, string>, agent = 'claude'): Promise<SentLaunch> {
  const createTerminal = vi.fn(async (_selector: string, _opts: SentLaunch) => ({
    handle: 'term-1'
  }))
  const runtime = {
    tabListHolderOf: vi.fn(async () => null),
    createTerminal,
    closeTerminal: vi.fn(async () => {})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: terminal creation reads only these members.
  const surfaces = agentLaunchSurfaceFactory({ runtime } as unknown as RpcContext)
  await surfaces.createTerminalAgent({ worktreeId: 'repo::wt', agent, options } as never)
  return createTerminal.mock.calls[0]![1]
}

describe('agent.launch from a paired client keeps every saved session option', () => {
  it('starts the same command as the desktop for Opus with Fast mode', async () => {
    const picked = { model: 'opus', fastMode: 'true' }
    const desktop = launchCommand(picked)
    expect(desktop).toContain('fastMode')

    const sent = await terminalLeg(picked)

    expect(launchCommand(hostSessionOptions(sent))).toBe(desktop)
    expect(sent.launchPreferences).toEqual({ model: 'opus' })
  })

  it('leaves a model-only launch as it was', async () => {
    const sent = await terminalLeg({ model: 'opus' })
    expect(launchCommand(hostSessionOptions(sent))).toBe(launchCommand({ model: 'opus' }))
    expect(sent.launchPreferences).toEqual({ model: 'opus' })
  })

  it('leaves out a permission the OpenCode terminal has no flag for, so the launch is not refused', async () => {
    const sent = await terminalLeg({ permissionMode: 'ask' }, 'opencode')
    const inputs = resolveAgentStartupPlanInputs({
      agent: 'opencode',
      settings: {},
      platform: process.platform,
      isRemote: false,
      shell: undefined,
      sessionOptions: hostSessionOptions(sent)
    })

    await expect(
      prepareOpenCodeModelStartupInputs({ inputs, prompt: '', cwd: '/repo' } as never)
    ).resolves.toEqual({ inputs })
  })

  it('keeps the permission the launch reads when both permission keys are saved', async () => {
    // permissionMode is read before mode. Codex has no Accept edits flag, so the user's own
    // permission (Ask here) applies, and leaving permissionMode out must not let mode turn it into
    // Full access.
    const ask = { agentPermissionDefault: 'ask' } as const
    const sent = await terminalLeg({ permissionMode: 'accept-edits', mode: 'full-access' }, 'codex')

    const userOwn = launchCommand({}, 'codex', ask)
    expect(launchCommand({ mode: 'full-access' }, 'codex', ask)).not.toBe(userOwn)
    expect(launchCommand(hostSessionOptions(sent), 'codex', ask)).toBe(userOwn)
  })

  it('gives a new workspace startup agent the same options', async () => {
    const createManagedWorktree = vi.fn(async (_args: Record<string, unknown>) => {
      throw new Error('stop after the request')
    })
    const runtime = {
      showRepo: vi.fn(async () => ({ id: 'repo', path: '/repo', connectionId: null })),
      createManagedWorktree
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the create request reads only these members.
    const workspaces = agentLaunchWorkspaceFactory({ runtime } as unknown as RpcContext, 'claude')
    await expect(
      workspaces.createWorktree({
        create: { repo: 'id:repo', name: 'fast' },
        startupAgent: 'claude',
        options: { model: 'opus', fastMode: 'true' }
      } as never)
    ).rejects.toThrow('stop after the request')

    const args = createManagedWorktree.mock.calls[0]![0]
    expect(args.startupSessionOptions).toEqual({ model: 'opus', fastMode: 'true' })
    expect(args.startupLaunchPreferences).toEqual({ model: 'opus' })
  })

  it('gives a new folder workspace startup agent the same options', async () => {
    const createFolderWorkspace = vi.fn(async (_args: Record<string, unknown>) => {
      throw new Error('stop after the request')
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the create request reads only these members.
    const context = { runtime: { createFolderWorkspace } } as unknown as RpcContext
    await expect(
      agentLaunchWorkspaceFactory(context, 'claude').createFolderWorkspace!({
        create: { projectGroupId: 'group-1' },
        startupAgent: 'claude',
        options: { model: 'opus', fastMode: 'true' }
      } as never)
    ).rejects.toThrow('stop after the request')

    const args = createFolderWorkspace.mock.calls[0]![0]
    expect(args.startupSessionOptions).toEqual({ model: 'opus', fastMode: 'true' })
    expect(args.startupLaunchPreferences).toEqual({ model: 'opus' })
  })
})
