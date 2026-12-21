import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { AGENT_LAUNCH_RUNTIME_CAPABILITIES } from '../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import type { Project, ProjectHostSetup } from '../../shared/project/project-types'
import { AgentLaunchReplay } from '../../shared/rpc-contract/agent-launch/agent-launch-params'
import { WorktreeCreate } from '../../shared/rpc-contract/workspaces/worktree-create-params'
import { normalizeCommandPositionals, parseArgs, validateCommandAndFlags } from '../arguments/args'
import { specPaths } from '../discovery/command-spec'
import { dispatch } from '../dispatch/dispatch'
import { RuntimeClient } from '../runtime/client'
import { COMMAND_SPECS } from '../specs'

const CWD = join(tmpdir(), 'orca-worktree-create-members-cwd')
const COMMAND_PATHS = COMMAND_SPECS.flatMap((spec) => specPaths(spec))

const FOLDER_PROJECT: Project = {
  id: 'proj-folder',
  displayName: 'example-app',
  badgeColor: '#3b82f6',
  kind: 'folder',
  isStandalone: true,
  sourceRepoIds: ['repo-folder'],
  createdAt: 1,
  updatedAt: 1,
  members: [
    {
      id: 'm-api',
      displayName: 'api',
      kind: 'git',
      sourcePath: '/projects/example-app/api'
    },
    {
      id: 'm-web',
      displayName: 'web',
      kind: 'git',
      sourcePath: '/projects/example-app/web'
    },
    {
      id: 'm-docs',
      displayName: 'docs',
      kind: 'git',
      sourcePath: '/projects/example-app/docs'
    },
    {
      id: 'm-shared',
      displayName: 'shared',
      kind: 'folder',
      sourcePath: '/projects/example-app/shared'
    }
  ]
}

const GIT_ROOT_PROJECT: Project = {
  id: 'proj-git',
  displayName: 'core-platform',
  badgeColor: '#10b981',
  kind: 'git',
  isStandalone: true,
  sourceRepoIds: ['repo-core'],
  createdAt: 1,
  updatedAt: 1,
  members: [
    {
      id: 'm-worker',
      displayName: 'worker',
      kind: 'git',
      repoId: 'repo-worker',
      sourcePath: '/projects/worker'
    },
    {
      id: 'm-core',
      displayName: 'core',
      kind: 'git',
      repoId: 'repo-core',
      sourcePath: '/projects/core'
    },
    {
      id: 'm-sdk',
      displayName: 'sdk',
      kind: 'git',
      repoId: 'repo-sdk',
      sourcePath: '/projects/sdk'
    }
  ]
}

const COLLIDING_NAMES_PROJECT: Project = {
  id: 'proj-mono',
  displayName: 'mono',
  badgeColor: '#8b5cf6',
  kind: 'folder',
  isStandalone: true,
  sourceRepoIds: ['repo-mono'],
  createdAt: 1,
  updatedAt: 1,
  members: [
    {
      id: 'm-services-app',
      displayName: 'app',
      kind: 'git',
      sourcePath: '/projects/mono/services/app'
    },
    {
      id: 'm-packages-app',
      displayName: 'app',
      kind: 'git',
      sourcePath: '/projects/mono/packages/app'
    },
    {
      id: 'm-assets',
      displayName: 'assets',
      kind: 'folder',
      sourcePath: '/projects/mono/assets'
    }
  ]
}

const SINGLE_REPO_PROJECT: Project = {
  id: 'proj-single',
  displayName: 'single-repo',
  badgeColor: '#64748b',
  kind: 'git',
  sourceRepoIds: ['repo-single'],
  createdAt: 1,
  updatedAt: 1
}

const SSH_MULTI_PROJECT: Project = {
  ...FOLDER_PROJECT,
  id: 'proj-ssh',
  displayName: 'ssh-multi',
  sourceRepoIds: ['repo-ssh']
}

const SETUPS: ProjectHostSetup[] = [
  {
    id: 'setup-folder',
    projectId: 'proj-folder',
    hostId: 'local',
    repoId: 'repo-folder',
    path: '/projects/example-app',
    displayName: 'example-app',
    kind: 'folder',
    setupState: 'ready',
    setupMethod: 'imported-existing-folder',
    createdAt: 1,
    updatedAt: 1
  },
  {
    id: 'setup-git',
    projectId: 'proj-git',
    hostId: 'local',
    repoId: 'repo-core',
    path: '/projects/core',
    displayName: 'core',
    kind: 'git',
    setupState: 'ready',
    setupMethod: 'imported-existing-folder',
    createdAt: 1,
    updatedAt: 1
  },
  {
    id: 'setup-mono',
    projectId: 'proj-mono',
    hostId: 'local',
    repoId: 'repo-mono',
    path: '/projects/mono',
    displayName: 'mono',
    kind: 'folder',
    setupState: 'ready',
    setupMethod: 'imported-existing-folder',
    createdAt: 1,
    updatedAt: 1
  },
  {
    id: 'setup-single',
    projectId: 'proj-single',
    hostId: 'local',
    repoId: 'repo-single',
    path: '/projects/single',
    displayName: 'single-repo',
    kind: 'git',
    setupState: 'ready',
    setupMethod: 'legacy-repo',
    createdAt: 1,
    updatedAt: 1
  },
  {
    id: 'setup-ssh',
    projectId: 'proj-ssh',
    hostId: 'ssh:box-1',
    repoId: 'repo-ssh',
    path: '/srv/example-app',
    displayName: 'ssh-multi',
    kind: 'folder',
    setupState: 'ready',
    setupMethod: 'imported-existing-folder',
    createdAt: 1,
    updatedAt: 1
  }
]

function createMockClient() {
  const projects = [
    FOLDER_PROJECT,
    GIT_ROOT_PROJECT,
    COLLIDING_NAMES_PROJECT,
    SINGLE_REPO_PROJECT,
    SSH_MULTI_PROJECT
  ]
  const client = new RuntimeClient('/mock/orca', undefined, null, null)
  const call = vi.spyOn(client, 'call').mockImplementation(async (method) => ({
    id: 'req-1',
    ok: true,
    _meta: { runtimeId: 'mock-host' },
    result:
      method === 'project.list'
        ? { projects }
        : method === 'projectHostSetup.list'
          ? { setups: SETUPS }
          : method === 'status.get'
            ? { capabilities: [...AGENT_LAUNCH_RUNTIME_CAPABILITIES] }
            : method === 'worktree.create'
              ? {
                  worktree: {
                    id: 'repo-folder::/workspaces/add-pagination',
                    repoId: 'repo-folder',
                    displayName: 'add-pagination',
                    branch: 'add-pagination',
                    path: '/workspaces/add-pagination'
                  }
                }
              : method === 'agent.launch' || method === 'agent.launchReplay'
                ? {
                    worktreeId: 'repo-folder::/workspaces/agent-pagination',
                    outcome: { kind: 'terminal', handle: 'term_1' },
                    receipt: { requestedSurface: null, detail: 'started' }
                  }
                : method === 'worktree.show'
                  ? {
                      worktree: {
                        id: 'repo-folder::/workspaces/agent-pagination',
                        repoId: 'repo-folder',
                        displayName: 'agent-pagination',
                        branch: 'agent-pagination',
                        path: '/workspaces/agent-pagination'
                      }
                    }
                  : {}
  }))
  return { client, call }
}

async function runCli(argv: string[], client: RuntimeClient): Promise<void> {
  const parsed = normalizeCommandPositionals(
    COMMAND_SPECS,
    parseArgs(argv, COMMAND_PATHS, COMMAND_SPECS)
  )
  validateCommandAndFlags(COMMAND_SPECS, parsed)
  await dispatch(parsed.commandPath, {
    flags: parsed.flags,
    client,
    cwd: CWD,
    json: parsed.flags.has('json'),
    rawArgs: argv
  })
}

function createCalls(call: ReturnType<typeof createMockClient>['call']) {
  return call.mock.calls.filter(
    ([method]) =>
      method === 'worktree.create' || method === 'agent.launch' || method === 'agent.launchReplay'
  )
}

describe('orca worktree create --member', () => {
  beforeEach(() => {
    vi.stubEnv(ORCA_AGENT_SESSION_ID_ENV, undefined)
    vi.stubEnv('ORCA_TERMINAL_HANDLE', '')
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('selects only the named Git members of a folder Multi-Repo Project in project order without mutating project defaults', async () => {
    const { client, call } = createMockClient()

    await runCli(
      [
        'worktree',
        'create',
        '--project',
        'example-app',
        '--name',
        'add-pagination',
        '--member',
        'web',
        '--member',
        'api',
        '--member',
        'api',
        '--no-parent',
        '--json'
      ],
      client
    )

    const createCall = call.mock.calls.find(([method]) => method === 'worktree.create')
    const parsedCreate = WorktreeCreate.parse(createCall?.[1])
    expect(parsedCreate.repo).toBe('id:repo-folder')
    expect(parsedCreate.repoHostId).toBe('local')
    expect(parsedCreate.selectedGitMemberIds).toEqual(['m-api', 'm-web'])
    expect(call.mock.calls.some(([method]) => method === 'project.update')).toBe(false)

    // Omitting --member preserves the full-project default (no selectedGitMemberIds sent).
    call.mockClear()
    await runCli(
      [
        'worktree',
        'create',
        '--project',
        'example-app',
        '--name',
        'all-members',
        '--no-parent',
        '--json'
      ],
      client
    )
    const defaultCreate = WorktreeCreate.parse(
      call.mock.calls.find(([method]) => method === 'worktree.create')?.[1]
    )
    expect(defaultCreate.selectedGitMemberIds).toBeUndefined()

    // With --agent, selectedGitMemberIds flows through agent.launchReplay target.create too.
    call.mockClear()
    await runCli(
      [
        'worktree',
        'create',
        '--project',
        'example-app',
        '--name',
        'agent-pagination',
        '--member',
        'm-api',
        '--agent',
        'codex',
        '--prompt',
        'Add cursor pagination',
        '--no-parent',
        '--json'
      ],
      client
    )
    const launchParams = AgentLaunchReplay.parse(
      call.mock.calls.find(([method]) => method === 'agent.launchReplay')?.[1]
    )
    expect(
      launchParams.target.kind === 'create-worktree'
        ? launchParams.target.create.selectedGitMemberIds
        : undefined
    ).toEqual(['m-api'])

    // --project-host-setup also accepts --member selectors.
    call.mockClear()
    await runCli(
      [
        'worktree',
        'create',
        '--project-host-setup',
        'setup-folder',
        '--name',
        'setup-subset',
        '--member',
        'web',
        '--no-parent',
        '--json'
      ],
      client
    )
    const setupCreate = WorktreeCreate.parse(
      call.mock.calls.find(([method]) => method === 'worktree.create')?.[1]
    )
    expect(setupCreate.selectedGitMemberIds).toEqual(['m-web'])
  })

  it('enforces the required Git root on Git-rooted Multi-Repo Projects and places the root member first', async () => {
    const { client, call } = createMockClient()

    await expect(
      runCli(
        [
          'worktree',
          'create',
          '--project',
          'core-platform',
          '--name',
          'worker-only',
          '--member',
          'worker',
          '--no-parent',
          '--json'
        ],
        client
      )
    ).rejects.toThrow(/required Git root/i)
    expect(createCalls(call)).toEqual([])

    await runCli(
      [
        'worktree',
        'create',
        '--project',
        'core-platform',
        '--name',
        'core-and-worker',
        '--member',
        'worker',
        '--member',
        'core',
        '--no-parent',
        '--json'
      ],
      client
    )
    const parsed = WorktreeCreate.parse(
      call.mock.calls.find(([method]) => method === 'worktree.create')?.[1]
    )
    expect(parsed.selectedGitMemberIds).toEqual(['m-core', 'm-worker'])
  })

  it('disambiguates colliding display names by relative path and rejects ambiguous, unknown, or folder members before creating', async () => {
    const { client, call } = createMockClient()

    await expect(
      runCli(
        [
          'worktree',
          'create',
          '--project',
          'mono',
          '--name',
          't1',
          '--member',
          'app',
          '--no-parent'
        ],
        client
      )
    ).rejects.toThrow(/Ambiguous --member app/i)

    await expect(
      runCli(
        [
          'worktree',
          'create',
          '--project',
          'mono',
          '--name',
          't2',
          '--member',
          'unknown',
          '--no-parent'
        ],
        client
      )
    ).rejects.toThrow(/Unknown --member "unknown"/i)

    await expect(
      runCli(
        [
          'worktree',
          'create',
          '--project',
          'mono',
          '--name',
          't3',
          '--member',
          'assets',
          '--no-parent'
        ],
        client
      )
    ).rejects.toThrow(/not a Git repository/i)

    await expect(
      runCli(
        [
          'worktree',
          'create',
          '--project',
          'example-app',
          '--name',
          't3-abs',
          '--member',
          '/api',
          '--no-parent'
        ],
        client
      )
    ).rejects.toThrow(/Unknown --member "\/api"/i)
    expect(createCalls(call)).toEqual([])

    await runCli(
      [
        'worktree',
        'create',
        '--project',
        'mono',
        '--name',
        't4',
        '--member',
        './services/app',
        '--member',
        '/projects/mono/packages/app',
        '--no-parent',
        '--json'
      ],
      client
    )
    const parsed = WorktreeCreate.parse(
      call.mock.calls.find(([method]) => method === 'worktree.create')?.[1]
    )
    expect(parsed.selectedGitMemberIds).toEqual(['m-services-app', 'm-packages-app'])
  })

  it('rejects invalid --member usage without --project, with --repo, blank values, single-repo projects, or SSH setups before creating', async () => {
    const { client, call } = createMockClient()

    await expect(
      runCli(['worktree', 'create', '--name', 't1', '--member', 'api', '--no-parent'], client)
    ).rejects.toThrow(/--member requires --project/i)

    await expect(
      runCli(
        [
          'worktree',
          'create',
          '--repo',
          'id:repo-1',
          '--name',
          't2',
          '--member',
          'api',
          '--no-parent'
        ],
        client
      )
    ).rejects.toThrow(/Choose either --repo or --project/i)

    await expect(
      runCli(
        [
          'worktree',
          'create',
          '--project',
          'example-app',
          '--name',
          't3',
          '--member',
          '   ',
          '--no-parent'
        ],
        client
      )
    ).rejects.toThrow(/Missing value for --member/i)

    await expect(
      runCli(
        [
          'worktree',
          'create',
          '--project',
          'single-repo',
          '--name',
          't4',
          '--member',
          'main',
          '--no-parent'
        ],
        client
      )
    ).rejects.toThrow(/does not have selectable Multi-Repo Project repositories/i)

    await expect(
      runCli(
        [
          'worktree',
          'create',
          '--project',
          'ssh-multi',
          '--name',
          't5',
          '--member',
          'api',
          '--no-parent'
        ],
        client
      )
    ).rejects.toThrow(/only supported for local Multi-Repo Project setups/i)

    expect(createCalls(call)).toEqual([])
  })
})
