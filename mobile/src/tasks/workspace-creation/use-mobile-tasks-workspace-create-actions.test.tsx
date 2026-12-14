import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_LAUNCH_DRAFT_PROMPT_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_SETUP_TRUST_MISMATCH_RUNTIME_CAPABILITY
} from '../../../../src/shared/agent-launch/contracts/agent-launch-runtime-capability'
import { WORKTREE_RUN_APPROVED_SETUP_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { OrcaHookTrustDrawer } from '../../components/hook-trust/OrcaHookTrustDrawer'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import {
  closeMobileNativeChatTabDraft,
  useMobileNativeChatDraft
} from '../../session/native-chat/composer/drafts/mobile-native-chat-draft-store'
import { mobileNativeChatScopeKey } from '../../session/native-chat/conversation/mobile-native-chat-scope-key'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ActionableTaskItem } from '../mobile-tasks-project-workspace-types'
import { routeTaskRepoCalls } from '../repositories/task-repo-host-routing'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { useMobileTasksClientSettingsActions } from '../screen-state/use-mobile-tasks-client-settings-actions'
import { renderMobileTasksOrcaYamlTrustDrawer } from './mobile-tasks-workspace-trust-drawers'
import { useMobileTasksWorkspaceCreateActions } from './use-mobile-tasks-workspace-create-actions'

vi.mock('react-native', () => ({
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Platform: { OS: 'ios', select: (options: Record<string, unknown>) => options.ios },
  Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove: () => {} }) }
}))
vi.mock('../../components/bottom-drawer/BottomDrawer', () => ({ BottomDrawer: () => null }))
vi.mock('react-native-safe-area-context', () => ({}))
vi.mock('../../platform/haptics/haptics', () => ({
  triggerError: () => {},
  triggerSuccess: () => {}
}))

const TASK_URL = 'https://github.com/stablyai/orca/issues/57398'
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
    repoName: 'orca'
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
  onTrustPrompt?: CreateModel['setOrcaYamlTrustPrompt']
}) {
  const noop = () => {}
  const repo = {
    id: 'repo-1',
    displayName: 'orca',
    ...(overrides.executionHostId ? { executionHostId: overrides.executionHostId } : {})
  }
  let actions!: ReturnType<typeof useMobileTasksWorkspaceCreateActions>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests supply the slice of WorkspaceSshStateModel read by useMobileTasksWorkspaceCreateActions.
  const model = {
    client: overrides.client,
    clientRef: { current: null },
    hostCapabilities: overrides.hostCapabilities,
    hostId: HOST_ID,
    repos: [repo],
    tasksSupported: true,
    taskStateHydrated: true,
    taskUiReady: true,
    runtimeTaskSettings: { defaultTuiAgent: 'pi', disabledTuiAgents: [] },
    trustedOrcaHooks: {},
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
    setOrcaYamlTrustPrompt: overrides.onTrustPrompt ?? noop,
    setRuntimeTaskSettings: noop,
    setSetupPrompt: noop,
    setWorkspaceAgent: noop,
    setWorkspaceAgentOverridden: noop,
    setWorkspaceCreateDraft: noop,
    setTrustedOrcaHooks: noop
  } as unknown as CreateModel
  function Harness() {
    actions = useMobileTasksWorkspaceCreateActions({
      ...model,
      ...useMobileTasksClientSettingsActions(model)
    })
    return null
  }
  const queryClient = new QueryClient()
  act(() => {
    root = create(
      <QueryClientProvider client={queryClient}>
        <Harness />
      </QueryClientProvider>
    )
  })
  return actions
}

it('runs reviewed Tasks setup on the created workspace host and saves trust on the desktop', async () => {
  const calls: { method: string; executionHost: unknown; params: unknown }[] = []
  const client: RpcClient = {
    ...createFakeRpcClient(),
    sendRequest: async (method, params, options) => {
      calls.push({ method, executionHost: options?.envelope?.executionHost, params })
      switch (method) {
        case 'settings.get':
        case 'repo.hooks':
        case 'ui.set':
          return { id: method, ok: true, result: {} }
        case 'status.get':
          return {
            id: method,
            ok: true,
            result: { capabilities: [WORKTREE_RUN_APPROVED_SETUP_RUNTIME_CAPABILITY] }
          }
        case 'worktree.create':
          return {
            id: method,
            ok: true,
            result: {
              worktree: { id: 'wt-server' },
              setupTrustMismatch: { contentHash: 'changed-hash', scriptContent: 'echo setup' }
            }
          }
        case 'worktree.runApprovedSetup':
          return { id: method, ok: true, result: { status: 'started' } }
        default:
          throw new Error(`Unexpected RPC method: ${method}`)
      }
    }
  }
  let orcaYamlTrustPrompt: CreateModel['orcaYamlTrustPrompt'] = null
  const actions = mountCreateActions({
    client: routeTaskRepoCalls(client, () => [{ id: 'repo-1', executionHostId: 'runtime:srv-1' }]),
    hostCapabilities: [],
    executionHostId: 'runtime:srv-1',
    onPush: () => {},
    onTrustPrompt: (prompt) => {
      orcaYamlTrustPrompt = typeof prompt === 'function' ? prompt(orcaYamlTrustPrompt) : prompt
    }
  })

  await actions.createWorkspace(taskItem, undefined, undefined, 'blank')
  calls.length = 0
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the harness supplies every field read by this drawer.
  const model = { ...actions, orcaYamlTrustPrompt } as unknown as ConnectionPresentationModel
  const drawer = renderMobileTasksOrcaYamlTrustDrawer(model)
  const { onAlwaysTrust }: React.ComponentProps<typeof OrcaHookTrustDrawer> = drawer.props
  await act(async () => onAlwaysTrust())

  expect(calls).toMatchObject([
    {
      method: 'ui.set',
      executionHost: undefined,
      params: { trustedOrcaHooks: { 'repo-1': { all: { approvedAt: expect.any(Number) } } } }
    },
    { method: 'status.get', executionHost: 'runtime:srv-1' },
    {
      method: 'worktree.runApprovedSetup',
      executionHost: 'runtime:srv-1',
      params: { worktree: 'id:wt-server', approvedSetupHash: 'changed-hash' }
    }
  ])
})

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
