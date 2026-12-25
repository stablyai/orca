import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionModelOption } from '../../../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import type { RuntimeStore } from '../../../construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { WorktreeStartupPlans } from '../../../workspaces/startup/worktree-startup-plans'
import { resolveUnlaunchedIntent } from './agent-launch-intent-resolution'

function makeModel(id: string, efforts: readonly string[]): AgentSessionModelOption {
  return {
    id,
    label: id,
    isDefault: false,
    efforts: efforts.map((value) => ({ value, label: value }))
  }
}

function makeRuntime(args: {
  workspacePath?: string
  connectionId?: string | null
  executionHostId?: 'local' | `ssh:${string}` | `runtime:${string}`
  antigravityChatAuth?: Record<string, unknown>
  projectGroups?: {
    id: string
    parentPath?: string
    connectionId?: string | null
    executionHostId?: 'local' | `ssh:${string}` | `runtime:${string}`
  }[]
  readListing?: (options: Record<string, unknown>) => Promise<{
    origin: string
    models: AgentSessionModelOption[]
  }>
}) {
  const settings = {
    ...createGlobalSettingsFixture(),
    ...(args.antigravityChatAuth ? { antigravityChatAuth: args.antigravityChatAuth } : {})
  }
  const catalogSpy = vi.fn(async () => ({
    read:
      args.readListing ??
      (async () => ({
        origin: 'live-session',
        models: [makeModel('gemini-4-neon', ['low', 'medium', 'high', 'xhigh'])]
      }))
  }))
  const repo = {
    id: 'repo-1',
    path: args.workspacePath ?? '/repo',
    connectionId: args.connectionId ?? null,
    executionHostId: args.executionHostId ?? 'local'
  }
  const store = {
    getSettings: () => settings,
    getProjects: () => [],
    getRepos: () => [repo],
    getRepo: () => repo,
    getFolderWorkspaces: () => [],
    getProjectGroups: () => args.projectGroups ?? []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolveUnlaunchedIntent only calls these mocked runtime hooks.
  const runtime = {
    requireStore: () => store,
    showTerminalWorkspaceLaunchScope: vi.fn(async () => ({
      id: 'wt-1',
      path: args.workspacePath ?? '/repo',
      connectionId: args.connectionId ?? null,
      repo,
      folderWorkspace: null
    })),
    showRepo: vi.fn(async () => repo),
    getStructuredAgentSessionCreateSupport: vi.fn(async () => ({ supported: true })),
    structuredAgentModelCatalog: catalogSpy
  } as unknown as OrcaRuntimeService
  return { runtime, catalogSpy }
}

describe('agent.launch Antigravity listed efforts', () => {
  it('trims options, relists before refusing, and attaches listedEfforts', async () => {
    const readListing = vi.fn(async (options: Record<string, unknown>) => ({
      origin: 'live-session',
      models: [
        makeModel(
          'gemini-4-neon',
          options.relist ? ['low', 'medium', 'high', 'xhigh'] : ['low', 'medium', 'high']
        )
      ]
    }))
    const { runtime } = makeRuntime({
      projectGroups: [{ id: 'grp-local', parentPath: '/group' }],
      readListing
    })

    const resolved = await resolveUnlaunchedIntent(
      {
        agent: 'antigravity',
        target: { kind: 'create-worktree', create: { repo: 'repo-1', name: 'feat' } },
        sessionOptions: { model: '  gemini-4-neon  ', effort: '  xhigh  ' }
      },
      runtime,
      null,
      { terminalOnly: true }
    )
    expect(resolved.intent.sessionOptions).toEqual({ model: 'gemini-4-neon', effort: 'xhigh' })
    expect(resolved.intent.listedEfforts).toEqual(['low', 'medium', 'high', 'xhigh'])
    expect(readListing).toHaveBeenCalledWith(expect.objectContaining({ relist: true }))

    const folderResolved = await resolveUnlaunchedIntent(
      {
        agent: 'antigravity',
        target: { kind: 'create-folder-workspace', create: { projectGroupId: 'grp-local' } },
        sessionOptions: { model: 'gemini-4-neon', effort: 'xhigh' }
      },
      runtime,
      null,
      { terminalOnly: true }
    )
    expect(folderResolved.intent.listedEfforts).toEqual(['low', 'medium', 'high', 'xhigh'])

    const blankEffort = await resolveUnlaunchedIntent(
      {
        agent: 'antigravity',
        target: { kind: 'existing', worktree: 'id:wt-1' },
        sessionOptions: { model: 'gemini-4-neon', effort: '   ' }
      },
      runtime,
      null,
      { terminalOnly: true }
    )
    expect(blankEffort.intent.sessionOptions).toEqual({ model: 'gemini-4-neon' })

    const chatFallback = await resolveUnlaunchedIntent(
      {
        agent: 'antigravity',
        target: { kind: 'existing', worktree: 'id:wt-1' },
        chatOptions: { model: 'gemini-4-neon', effort: 'xhigh' }
      },
      runtime,
      null,
      { terminalOnly: true }
    )
    expect(chatFallback.intent.listedEfforts).toEqual(['low', 'medium', 'high', 'xhigh'])

    await expect(
      resolveUnlaunchedIntent(
        {
          agent: 'antigravity',
          target: { kind: 'existing', worktree: 'id:wt-1' },
          sessionOptions: { model: 'gemini-4-neon', effort: 'max' }
        },
        runtime,
        null,
        { terminalOnly: true }
      )
    ).rejects.toThrow(
      'Agent antigravity model gemini-4-neon does not support effort max. Supported efforts: low, medium, high, xhigh.'
    )
  })

  it('fails closed on off-host or non-personal terminals while keeping Chat open', async () => {
    const scenarios = [
      {
        setup: makeRuntime({ connectionId: 'box', executionHostId: 'ssh:box' }),
        target: { kind: 'existing' as const, worktree: 'id:wt-1' }
      },
      {
        setup: makeRuntime({ connectionId: null, executionHostId: 'runtime:peer-1' }),
        target: { kind: 'existing' as const, worktree: 'id:wt-1' }
      },
      {
        setup: makeRuntime({ workspacePath: '\\\\wsl$\\Ubuntu\\home\\dev\\repo' }),
        target: { kind: 'existing' as const, worktree: 'id:wt-1' }
      },
      {
        setup: makeRuntime({}),
        target: { kind: 'existing' as const, worktree: 'id:wt-1' },
        cwd: '\\\\wsl$\\Ubuntu\\home\\dev\\repo'
      },
      {
        setup: makeRuntime({
          projectGroups: [{ id: 'grp-1', parentPath: '\\\\wsl$\\Ubuntu\\home\\dev\\group' }]
        }),
        target: { kind: 'create-folder-workspace' as const, create: { projectGroupId: 'grp-1' } }
      },
      {
        setup: makeRuntime({ antigravityChatAuth: { method: 'gemini-api-key' } }),
        target: { kind: 'existing' as const, worktree: 'id:wt-1' }
      }
    ]

    for (const scenario of scenarios) {
      await expect(
        resolveUnlaunchedIntent(
          {
            agent: 'antigravity',
            target: scenario.target,
            ...(scenario.cwd ? { cwd: scenario.cwd } : {}),
            sessionOptions: { model: 'gemini-4-neon', effort: 'xhigh' }
          },
          scenario.setup.runtime,
          null,
          { terminalOnly: true }
        )
      ).rejects.toThrow('Agent antigravity model gemini-4-neon does not support effort xhigh.')

      const allowed = await resolveUnlaunchedIntent(
        {
          agent: 'antigravity',
          target: scenario.target,
          ...(scenario.cwd ? { cwd: scenario.cwd } : {}),
          sessionOptions: { model: 'gemini-4-neon', effort: 'high' }
        },
        scenario.setup.runtime,
        null,
        { terminalOnly: true }
      )
      expect(allowed.intent.listedEfforts).toBeUndefined()
      expect(scenario.setup.catalogSpy).not.toHaveBeenCalled()
    }

    const chatSetup = makeRuntime({ antigravityChatAuth: { method: 'gemini-api-key' } })
    const structured = await resolveUnlaunchedIntent(
      {
        agent: 'antigravity',
        target: { kind: 'existing', worktree: 'id:wt-1' },
        surface: 'chat',
        sessionOptions: { model: 'gemini-4-neon', effort: 'xhigh' }
      },
      chatSetup.runtime,
      null
    )
    expect(structured.decidedMode.mode).toBe('structured')
    expect(structured.intent.sessionOptions).toEqual({ model: 'gemini-4-neon', effort: 'xhigh' })
  })

  it('carries listedEfforts through WorktreeStartupPlans.forDraft', async () => {
    vi.stubEnv('HOME', '/nonexistent-orca-test-home')
    vi.stubEnv('USERPROFILE', '/nonexistent-orca-test-home')
    try {
      const settings = createGlobalSettingsFixture()
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WorktreeStartupPlans.forDraft only reads getSettings() on the store.
      const store = { getSettings: () => settings } as unknown as RuntimeStore
      const plans = new WorktreeStartupPlans({
        getStore: () => store,
        resolveLaunchRuntime: () => ({
          platform: 'linux',
          shell: 'posix',
          launchRuntime: {
            platform: 'linux',
            pty: { shellOverride: undefined, terminalWindowsWslDistro: null }
          }
        })
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: buildWorktreeStartupForDraft only reads path, connectionId, and executionHostId.
      const repo = {
        path: '/repo',
        connectionId: null,
        executionHostId: 'local'
      } as unknown as Repo

      const built = await plans.forDraft(repo, 'review the PR', 'antigravity', 'cli', {
        createdWithAgent: 'antigravity',
        startupAgentArgs: null,
        startupSessionOptions: { model: 'gemini-4-neon', effort: 'xhigh' },
        startupLaunchPreferences: {
          model: 'gemini-4-neon',
          effort: 'xhigh',
          listedEfforts: ['low', 'medium', 'high', 'xhigh']
        }
      })
      expect(built?.startup.command).toBe("agy '--model' 'gemini-4-neon' '--effort' 'xhigh'")
      expect(built?.draftPaste).toEqual({ agent: 'antigravity', content: 'review the PR' })
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
