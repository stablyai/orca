import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_LAUNCH_DRAFT_PROMPT_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_SETUP_TRUST_MISMATCH_RUNTIME_CAPABILITY
} from '../../../../src/shared/agent-launch/contracts/agent-launch-runtime-capability'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import {
  closeMobileNativeChatTabDraft,
  useMobileNativeChatDraft
} from '../../session/native-chat/composer/drafts/mobile-native-chat-draft-store'
import { mobileNativeChatScopeKey } from '../../session/native-chat/conversation/mobile-native-chat-scope-key'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ActionableTaskItem } from '../mobile-tasks-project-workspace-types'
import { useMobileTasksWorkspaceCreateActions } from './use-mobile-tasks-workspace-create-actions'

vi.mock('react-native', () => ({}))
vi.mock('../../platform/haptics/haptics', () => ({
  triggerError: () => {},
  triggerSuccess: () => {}
}))

const TASK_URL = 'https://github.com/brandonhsz/Topoductor/issues/57398'
const HOST_ID = 'host-1'

const DRAFT_LAUNCH_CAPABILITIES = [
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_SETUP_TRUST_MISMATCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_DRAFT_PROMPT_RUNTIME_CAPABILITY
]

const taskItem: Extract<ActionableTaskItem, { provider: 'github' }> = {
  key: 'github:57398',
  provider: 'github',
  title: 'Open ChatUI for task workspaces',
  subtitle: '#57398',
  status: 'open',
  updatedAt: '2026-12-05T00:00:00Z',
  source: {
    id: '57398',
    type: 'issue',
    number: 57398,
    title: 'Open ChatUI for task workspaces',
    state: 'open',
    url: TASK_URL,
    labels: [],
    updatedAt: '2026-12-05T00:00:00Z',
    author: null,
    repoId: 'repo-1',
    repoName: 'topo'
  }
}

type CreateModel = Parameters<typeof useMobileTasksWorkspaceCreateActions>[0]

let root: ReactTestRenderer | null = null

afterEach(() => {
  act(() => root?.unmount())
  root = null
  for (const worktreeId of ['wt-pi-desktop', 'wt-pi-server']) {
    const scope = mobileNativeChatScopeKey(HOST_ID, worktreeId, 'agent-session:sess-pi')
    if (scope) {
      closeMobileNativeChatTabDraft(scope)
    }
  }
})

function readStoredDraft(scope: string): string {
  let text = ''
  let probe: ReactTestRenderer | null = null
  function Probe() {
    text = useMobileNativeChatDraft(scope)
    return null
  }
  act(() => {
    probe = create(<Probe />)
  })
  act(() => {
    probe?.unmount()
  })
  return text
}

function mountCreateActions(overrides: {
  client: RpcClient
  hostCapabilities: string[]
  executionHostId?: `runtime:${string}`
  onPush: (href: string) => void
  onError?: (message: string) => void
}) {
  const noop = () => {}
  const repo = {
    id: 'repo-1',
    displayName: 'topo',
    ...(overrides.executionHostId ? { executionHostId: overrides.executionHostId } : {})
  }
  let actions!: ReturnType<typeof useMobileTasksWorkspaceCreateActions>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests supply the slice of WorkspaceSshStateModel read by useMobileTasksWorkspaceCreateActions.
  const model = {
    client: overrides.client,
    hostCapabilities: overrides.hostCapabilities,
    hostId: HOST_ID,
    repos: [repo],
    tasksSupported: true,
    taskStateHydrated: true,
    runtimeTaskSettings: { defaultTuiAgent: 'pi', disabledTuiAgents: [] },
    trustedTopoHooks: {},
    workspaceDetectedAgentIds: new Set(['pi']),
    workspaceLastAutoName: '',
    ensureWorkspaceSshReady: async () => {},
    getWorkspaceTargetRepo: () => repo,
    resolveCreateSetupDecision: async () => ({
      kind: 'decision' as const,
      decision: 'inherit' as const
    }),
    router: { push: overrides.onPush },
    setActionItem: noop,
    setCreatingKey: noop,
    setError: overrides.onError ?? noop,
    setTopoYamlTrustPrompt: noop,
    setRuntimeTaskSettings: noop,
    setSetupPrompt: noop,
    setWorkspaceAgent: noop,
    setWorkspaceAgentOverridden: noop,
    setWorkspaceCreateDraft: noop
  } as unknown as CreateModel
  function Harness() {
    actions = useMobileTasksWorkspaceCreateActions(model)
    return null
  }
  act(() => {
    root = create(<Harness />)
  })
  return actions
}

describe('useMobileTasksWorkspaceCreateActions agent.launch routing', () => {
  it('routes Tasks workspace creation through agent.launchReplay for Pi and seeds the structured chat draft', async () => {
    const calls: { method: string; params: unknown }[] = []
    const navigated: string[] = []
    const client: RpcClient = {
      ...createFakeRpcClient(),
      sendRequest: async (method, params) => {
        calls.push({ method, params })
        if (method === 'settings.get') {
          return {
            id: '1',
            ok: true,
            result: { settings: { defaultTuiAgent: 'pi', disabledTuiAgents: [] } }
          }
        }
        if (method === 'repo.hooks') {
          return {
            id: '2',
            ok: true,
            result: {
              hasHooksFile: false,
              hooks: null,
              setupRunPolicy: 'run-by-default',
              source: null
            }
          }
        }
        if (method === 'agent.launchReplay') {
          return {
            id: '3',
            ok: true,
            result: {
              worktreeId: 'wt-pi-desktop',
              outcome: {
                kind: 'structured',
                sessionId: 'sess-pi',
                handle: 'agent-session:sess-pi',
                tabId: 'agent-session:sess-pi'
              },
              receipt: {
                mode: 'structured',
                preferred: 'structured',
                reason: 'user_default',
                detail: 'Started a structured chat session.'
              },
              prompt: { delivery: 'draft', outcome: 'not-delivered' }
            }
          }
        }
        throw new Error(`Unexpected RPC method: ${method}`)
      }
    }

    const actions = mountCreateActions({
      client,
      hostCapabilities: DRAFT_LAUNCH_CAPABILITIES,
      onPush: (href) => navigated.push(href)
    })

    await act(async () => {
      await actions.createWorkspace(taskItem, undefined, undefined, 'pi')
    })

    const launchCall = calls.find((call) => call.method === 'agent.launchReplay')
    expect(launchCall?.params).toMatchObject({
      agent: 'pi',
      prompt: { text: TASK_URL, delivery: 'draft' },
      target: {
        kind: 'create-worktree',
        create: {
          repo: 'id:repo-1',
          linkedIssue: 57398
        }
      }
    })
    expect(calls.some((call) => call.method === 'worktree.create')).toBe(false)
    expect(navigated).toEqual([
      '/h/host-1/session/wt-pi-desktop?name=Open+ChatUI+for+task+workspaces&created=1'
    ])
    const scope = mobileNativeChatScopeKey(HOST_ID, 'wt-pi-desktop', 'agent-session:sess-pi')
    expect(scope).not.toBeNull()
    expect(readStoredDraft(scope ?? '')).toBe(TASK_URL)
  })

  it('scopes capability reads and agent.launchReplay to a remote server repo execution host', async () => {
    const calls: { method: string; executionHost?: unknown }[] = []
    const navigated: string[] = []
    const client: RpcClient = {
      ...createFakeRpcClient(),
      sendRequest: async (method, _params, options) => {
        calls.push({ method, executionHost: options?.envelope?.executionHost })
        if (method === 'settings.get') {
          return {
            id: '1',
            ok: true,
            result: { settings: { defaultTuiAgent: 'pi', disabledTuiAgents: [] } }
          }
        }
        if (method === 'repo.hooks') {
          return {
            id: '2',
            ok: true,
            result: {
              hasHooksFile: false,
              hooks: null,
              setupRunPolicy: 'run-by-default',
              source: null
            }
          }
        }
        if (method === 'status.get') {
          return { id: '3', ok: true, result: { capabilities: DRAFT_LAUNCH_CAPABILITIES } }
        }
        if (method === 'agent.launchReplay') {
          return {
            id: '4',
            ok: true,
            result: {
              worktreeId: 'wt-pi-server',
              outcome: {
                kind: 'structured',
                sessionId: 'sess-pi',
                handle: 'agent-session:sess-pi',
                tabId: 'agent-session:sess-pi'
              },
              receipt: {
                mode: 'structured',
                preferred: 'structured',
                reason: 'user_default',
                detail: 'Started a structured chat session.'
              },
              prompt: { delivery: 'draft', outcome: 'not-delivered' }
            }
          }
        }
        throw new Error(`Unexpected RPC method: ${method}`)
      }
    }

    const actions = mountCreateActions({
      client,
      hostCapabilities: [],
      executionHostId: 'runtime:srv-1',
      onPush: (href) => navigated.push(href)
    })

    await act(async () => {
      await actions.createWorkspace(taskItem, undefined, undefined, 'pi')
    })

    expect(
      calls.filter((call) => call.executionHost === 'runtime:srv-1').map((call) => call.method)
    ).toEqual(['status.get', 'agent.launchReplay'])
    expect(navigated).toEqual([
      '/h/host-1/session/wt-pi-server?name=Open+ChatUI+for+task+workspaces&created=1&executionHost=runtime%3Asrv-1'
    ])
  })

  it('does not loop collision retries when a legacy create fails on a fixed branchNameOverride', async () => {
    let createCalls = 0
    let errorMessage = ''
    const client: RpcClient = {
      ...createFakeRpcClient(),
      sendRequest: async (method) => {
        if (method === 'settings.get') {
          return {
            id: '1',
            ok: true,
            result: { settings: { defaultTuiAgent: 'pi', disabledTuiAgents: [] } }
          }
        }
        if (method === 'repo.hooks') {
          return {
            id: '2',
            ok: true,
            result: {
              hasHooksFile: false,
              hooks: null,
              setupRunPolicy: 'run-by-default',
              source: null
            }
          }
        }
        if (method === 'worktree.create') {
          createCalls += 1
          return {
            id: '3',
            ok: false,
            error: {
              code: 'worktree_create_failed',
              message: 'Branch "feature/fixed" already exists.'
            }
          }
        }
        throw new Error(`Unexpected RPC method: ${method}`)
      }
    }

    const actions = mountCreateActions({
      client,
      hostCapabilities: [],
      onPush: () => {},
      onError: (msg) => {
        errorMessage = msg
      }
    })

    await act(async () => {
      await actions.createWorkspace(
        taskItem,
        undefined,
        undefined,
        'pi',
        undefined,
        undefined,
        undefined,
        'feature/fixed'
      )
    })

    expect(createCalls).toBe(1)
    expect(errorMessage).toContain('already exists')
  })
})

describe('useMobileTasksWorkspaceCreateActions hosted review start point', () => {
  const headSha = '0123456789abcdef0123456789abcdef01234567'
  const pushTarget = { remoteName: 'origin', branchName: 'feature/login-fix' }
  const source = {
    id: '42',
    number: 42,
    title: 'Fix login',
    url: 'https://example.com/review/42',
    labels: [],
    updatedAt: '2026-12-05T00:00:00Z',
    author: null,
    repoId: 'repo-1',
    repoName: 'topo',
    branchName: 'feature/login-fix',
    baseRefName: 'develop',
    isCrossRepository: false
  }
  type HostedCase = {
    item: ActionableTaskItem
    resolveMethod: string
    resolveParams: Record<string, unknown>
    startPoint: Record<string, unknown>
  }
  const githubCase: HostedCase = {
    item: {
      key: 'github:42',
      provider: 'github',
      title: 'Fix login',
      subtitle: '#42',
      status: 'open',
      updatedAt: source.updatedAt,
      source: { ...source, type: 'pr', state: 'open' }
    },
    resolveMethod: 'worktree.resolvePrBase',
    resolveParams: {
      repo: 'id:repo-1',
      prNumber: 42,
      headRefName: 'feature/login-fix',
      baseRefName: 'develop',
      isCrossRepository: false
    },
    startPoint: {
      baseBranch: headSha,
      compareBaseRef: 'refs/remotes/origin/develop',
      branchNameOverride: 'feature/login-fix',
      pushTarget
    }
  }
  const gitlabCase: HostedCase = {
    item: {
      key: 'gitlab:42',
      provider: 'gitlab',
      title: 'Fix login',
      subtitle: '!42',
      status: 'open',
      updatedAt: source.updatedAt,
      source: { ...source, type: 'mr', state: 'opened' }
    },
    resolveMethod: 'worktree.resolveMrBase',
    resolveParams: {
      repo: 'id:repo-1',
      mrIid: 42,
      sourceBranch: 'feature/login-fix',
      targetBranch: 'develop',
      isCrossRepository: false
    },
    startPoint: {
      baseBranch: 'origin/feature/login-fix',
      compareBaseRef: 'refs/remotes/origin/develop',
      pushTarget
    }
  }

  it.each([githubCase, gitlabCase])(
    'sends the work item branches to $resolveMethod and creates from its start point',
    async ({ item, resolveMethod, resolveParams, startPoint }) => {
      const calls: { method: string; params: unknown }[] = []
      const client: RpcClient = {
        ...createFakeRpcClient(),
        sendRequest: async (method, params) => {
          calls.push({ method, params })
          if (method === 'settings.get') {
            return { id: '1', ok: true, result: { settings: { disabledTuiAgents: [] } } }
          }
          if (method === resolveMethod) {
            return { id: '2', ok: true, result: startPoint }
          }
          if (method === 'repo.hooks') {
            return {
              id: '3',
              ok: true,
              result: { hasHooksFile: false, hooks: null, setupRunPolicy: 'run-by-default' }
            }
          }
          if (method === 'worktree.create') {
            return { id: '4', ok: true, result: { worktree: { id: 'wt-review' } } }
          }
          throw new Error(`Unexpected RPC method: ${method}`)
        }
      }

      const actions = mountCreateActions({ client, hostCapabilities: [], onPush: () => {} })
      await act(async () => {
        await actions.createWorkspace(item, undefined, undefined, 'blank')
      })

      expect(calls.find((call) => call.method === resolveMethod)?.params).toEqual(resolveParams)
      const creates = calls.filter((call) => call.method === 'worktree.create')
      expect(creates).toHaveLength(1)
      expect(creates[0]?.params).toMatchObject(startPoint)
    }
  )

  it('creates once on the PR branch instead of renaming it on a collision', async () => {
    let createCalls = 0
    const client: RpcClient = {
      ...createFakeRpcClient(),
      sendRequest: async (method) => {
        if (method === 'settings.get') {
          return { id: '1', ok: true, result: { settings: { disabledTuiAgents: [] } } }
        }
        if (method === 'worktree.resolvePrBase') {
          return { id: '2', ok: true, result: githubCase.startPoint }
        }
        if (method === 'repo.hooks') {
          return {
            id: '3',
            ok: true,
            result: { hasHooksFile: false, hooks: null, setupRunPolicy: 'run-by-default' }
          }
        }
        if (method === 'worktree.create') {
          createCalls += 1
          return {
            id: '4',
            ok: false,
            error: {
              code: 'worktree_create_failed',
              message: 'Branch "feature/login-fix" already exists.'
            }
          }
        }
        throw new Error(`Unexpected RPC method: ${method}`)
      }
    }

    const actions = mountCreateActions({ client, hostCapabilities: [], onPush: () => {} })
    await act(async () => {
      await actions.createWorkspace(githubCase.item, undefined, undefined, 'blank')
    })

    expect(createCalls).toBe(1)
  })
})
