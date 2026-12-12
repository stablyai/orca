import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { runtimeOwnedRepoState, TEST_REPO } from '@/store/repos/repo.test-fixture'
import { prepareDirectLaunchContext } from '@/lib/workspace/creation/work-item/launch-work-item-direct-preflight'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { createGlobalSettingsFixture } from '../../../../../../shared/settings/global-settings-test-fixture'
import { buildSourceControlAgentDeliveryPlan } from './buildSourceControlAgentDeliveryPlan'

const REPO_ID = 'paired-repo'
const WORKTREE = makeWorktree({
  id: 'paired-worktree',
  repoId: REPO_ID,
  path: 'C:\\repos\\project',
  hostId: 'runtime:server'
})
// Valid only for PowerShell: the backtick escapes the quote there but leaves a POSIX quote open.
const POWERSHELL_ONLY_ARGS = "--append-system-prompt don`'t"
// Valid only for POSIX: the backslash escapes the quote there but leaves a PowerShell quote open.
const POSIX_ONLY_ARGS = "--append-system-prompt don\\'t"

type PlanOverrides = Partial<Parameters<typeof buildSourceControlAgentDeliveryPlan>[0]>

function planStatus(agentArgs: string, overrides: PlanOverrides = {}) {
  return buildSourceControlAgentDeliveryPlan({
    selectedAgent: 'claude',
    commandInput: 'Fix the checks',
    agentArgs,
    detectedAgents: ['claude'],
    connectionUnavailable: false,
    launchPlatform: 'win32',
    ...overrides
  }).status
}

beforeEach(() => {
  // The client runs Git Bash (POSIX quoting); the paired server falls back to PowerShell.
  // The newest observation outranks any local terminal probe a shared worker kept from an earlier file.
  setLocalRuntimeCapabilitiesForTests([], true, Number.MAX_SAFE_INTEGER)
  useAppStore.setState({
    ...runtimeOwnedRepoState('server', REPO_ID, WORKTREE.path),
    settings: createGlobalSettingsFixture({ terminalWindowsShell: 'git-bash' }),
    worktreesByRepo: { [REPO_ID]: [WORKTREE] },
    runtimeStatusByEnvironmentId: new Map([
      [
        'server',
        {
          checkedAt: 1,
          status: {
            ...createCompatibleRuntimeStatusResponse('paired-windows').result,
            hostPlatform: 'win32',
            terminalWindowsShell: 'git-bash',
            gitBashAvailable: false
          }
        }
      ]
    ])
  })
})

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  setLocalRuntimeCapabilitiesForTests(null)
})

it('validates AI launch arguments with the client shell when no owner is targeted', () => {
  expect([planStatus(POWERSHELL_ONLY_ARGS), planStatus(POSIX_ONLY_ARGS)]).toEqual(['error', 'idle'])
})

it.each([
  ['workspace', { worktreeId: WORKTREE.id }],
  ['repo', { repoId: REPO_ID }]
])('validates AI launch arguments with the paired Windows %s owner shell', (_target, target) => {
  expect([planStatus(POWERSHELL_ONLY_ARGS, target), planStatus(POSIX_ONLY_ARGS, target)]).toEqual([
    'idle',
    'error'
  ])
})

it.each([
  [
    'a disabled agent',
    {
      agentLaunchPreferences: { defaultTuiAgent: undefined, disabledTuiAgents: ['claude' as const] }
    }
  ],
  ['an undetected agent', { detectedAgents: [] }],
  ['empty command input', { commandInput: '  ' }]
])('reports %s while the paired host has not reported its facts', (_case, overrides) => {
  useAppStore.setState({ runtimeStatusByEnvironmentId: new Map() })
  for (const target of [{ worktreeId: WORKTREE.id }, { repoId: REPO_ID }]) {
    // Withheld host: the launch, not this preflight, owns argument quoting.
    expect(planStatus(POSIX_ONLY_ARGS, target)).toBe('idle')
    expect(planStatus(POSIX_ONLY_ARGS, { ...target, ...overrides })).toBe('error')
  }
})

it('checks a local Windows repo with the Git Bash tab shell the PR Checks direct launch uses', () => {
  useAppStore.setState({ repos: [TEST_REPO] })
  const direct = prepareDirectLaunchContext(useAppStore.getState(), {
    repoId: TEST_REPO.id,
    launchPlatform: 'win32',
    openModalFallback: vi.fn()
  })
  expect(direct && 'shell' in direct ? direct.shell : null).toBe('posix')
  const target = { repoId: TEST_REPO.id }
  expect([planStatus(POWERSHELL_ONLY_ARGS, target), planStatus(POSIX_ONLY_ARGS, target)]).toEqual([
    'error',
    'idle'
  ])
})
