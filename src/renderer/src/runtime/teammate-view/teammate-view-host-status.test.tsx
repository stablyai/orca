// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { markHydratedBrowserPageHandles } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { subscribeRuntimeHostConnectionState } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import {
  readStructuredChatHostPermissionVerdict,
  useStructuredChatHostPermissionVerdict
} from '@/runtime/native-chat/host-capabilities/structured-chat-host-permission'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import {
  attemptStructuredAgentSessionSend,
  resetStructuredAgentSessionFencesForTests
} from '@/components/native-chat/session/structured/delivery/structured-agent-session-send-attempt'
import { useStructuredAgentSessionHold } from '@/components/native-chat/session/structured/use-structured-agent-session-hold'
import { createNativeChatComposerWorkspaceSelector } from '@/components/native-chat/composer/controls/native-chat-composer-workspace'
import { selectExecutionHostDisplayLabel } from '../hosts/display/execution-host-display-label'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { teammateViewHostId } from '../../../../shared/workspace/identity/teammate-view-owner-name'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../shared/remote-runtime/protocol/protocol-version'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { BROWSER_CLIENT_HOSTING_RUNTIME_CAPABILITIES } from '../../../../shared/browser/client-hosting/browser-client-hosting-eligibility'
import { BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY } from '../../../../shared/browser/runtime/browser-runtime-capabilities'
import { setLocalRuntimeCapabilitiesForTests } from '../hosts/capabilities/local-runtime-capabilities'
import { createWebRuntimeBrowserCreationContext } from '../browser/creation/web-runtime-browser-creation-context'
import { clearRuntimeCompatibilityCache } from '../rpc/compatibility/runtime-compatibility-cache'
import { ensureRuntimeEnvironmentCompatible } from '../rpc/compatibility/runtime-compatibility-probe'
import { resetWebSessionTabsSyncTestState } from '../web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import { viewTeammateWorkspace } from './teammate-view-owner'

const HOME = 'folder:home-1'
const K = personWorkspaceKey({ folderWorkspaceId: 'home-1', botId: 'agent-1', accountId: 'acct-p' })
const VIEW = `teammate-view:${K}`
const AGENT = {
  id: 'agent-1',
  hostId: LOCAL_EXECUTION_HOST_ID,
  folderWorkspaceId: 'home-1',
  shareViewer: undefined
} as const

const VIEW_STATUS: RuntimeStatus = {
  runtimeId: 'runtime-host',
  machineName: "Owner's MacBook Pro",
  rendererGraphEpoch: 1,
  graphStatus: 'ready',
  authoritativeWindowId: null,
  liveTabCount: 0,
  liveLeafCount: 0,
  protocolVersion: RUNTIME_PROTOCOL_VERSION,
  capabilities: [
    ...BROWSER_CLIENT_HOSTING_RUNTIME_CAPABILITIES,
    BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY
  ],
  deviceScope: 'runtime'
}

function setupApi(extraAnswer?: (method: string, params: unknown) => unknown) {
  const sent: { selector: string; method: string; params?: unknown }[] = []
  vi.stubGlobal('api', {
    ...window.api,
    runtime: {
      call: vi.fn(async () => ({ id: 'l', ok: true, result: {} })),
      subscribe: vi.fn(async () => ({ unsubscribe: vi.fn() }))
    },
    runtimeEnvironments: {
      call: vi.fn(async (args: { selector: string; method: string; params?: unknown }) => {
        sent.push(args)
        const custom = extraAnswer?.(args.method, args.params)
        if (custom !== undefined) {
          return { id: 'r', ok: true, result: custom, _meta: { runtimeId: 'runtime-host' } }
        }
        return {
          id: 'r',
          ok: true,
          result: args.method === 'status.get' ? VIEW_STATUS : {},
          _meta: { runtimeId: 'runtime-host' }
        }
      }),
      getStatus: vi.fn(async () => ({ id: 's', ok: true, result: VIEW_STATUS })),
      subscribe: vi.fn(async () => ({ unsubscribe: vi.fn(), sendBinary: vi.fn() }))
    }
  })
  return { sent }
}

function ownerOnHome(): void {
  useAppStore.setState(
    {
      ...useAppStore.getInitialState(),
      remoteBrowserPageHandlesByPageId: markHydratedBrowserPageHandles({})
    },
    true
  )
  useAppStore.setState({
    activeView: 'terminal',
    workspaceSessionReady: true,
    folderWorkspaces: [
      makeFolderWorkspace({
        id: 'home-1',
        name: 'Helper',
        folderPath: '/home/agent-1',
        executionHostId: LOCAL_EXECUTION_HOST_ID
      })
    ]
  })
  useAppStore.getState().setActiveWorktree(HOME, LOCAL_EXECUTION_HOST_ID)
}

describe('teammate view host status, chat materialization, and device-scoped chat paths', () => {
  beforeEach(() => {
    clearRuntimeCompatibilityCache()
    resetWebSessionTabsSyncTestState()
    resetStructuredAgentSessionFencesForTests()
    setLocalRuntimeCapabilitiesForTests([SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY])
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    clearRuntimeCompatibilityCache()
    resetWebSessionTabsSyncTestState()
    resetStructuredAgentSessionFencesForTests()
    setLocalRuntimeCapabilitiesForTests(null)
  })

  it('reads view capabilities and deviceScope when staging a browser tab so the page id matches the host', async () => {
    setupApi()
    ownerOnHome()
    act(() => viewTeammateWorkspace(AGENT, 'acct-p', 'people-row'))
    await ensureRuntimeEnvironmentCompatible(VIEW)

    expect(readRuntimeStatuses().has(VIEW)).toBe(false)
    const context = createWebRuntimeBrowserCreationContext({ worktreeId: K }, VIEW)
    expect(context.hostSupportsKnownPageId).toBe(true)
    expect(context.expectsClientHosting).toBe(true)
  })

  it('materializes a newly revealed Home chat from session.tabs.list over the view without a toast', async () => {
    const chatTab = {
      type: 'agent-session',
      id: 'agent-session:new-chat-1',
      sessionId: 'new-chat-1',
      title: 'Home',
      agent: 'claude',
      isActive: true,
      status: 'idle'
    }
    setupApi((method) => {
      if (method === 'agentSession.reveal') {
        return { ok: true, sessionId: 'new-chat-1', workspaceId: K, agent: 'claude' }
      }
      if (method === 'session.tabs.list') {
        return {
          worktree: K,
          publicationEpoch: 'renderer:epoch-1',
          snapshotVersion: 2,
          snapshotAuthority: 'authoritative',
          activeGroupId: 'host-g-1',
          activeTabId: chatTab.id,
          activeTabType: 'agent-session',
          tabGroups: [{ id: 'host-g-1', activeTabId: chatTab.id, tabOrder: [chatTab.id] }],
          tabs: [chatTab]
        }
      }
      return undefined
    })
    ownerOnHome()
    const toastError = vi.spyOn(toast, 'error').mockImplementation(() => '')
    act(() => viewTeammateWorkspace(AGENT, 'acct-p', 'people-row'))
    await ensureRuntimeEnvironmentCompatible(VIEW)

    // Keep the activation refresh and its scheduled retries inside this view's API fixture.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const opened = await act(() =>
      activateAiVaultStructuredSession(
        { structuredSession: { workspaceId: K, sessionId: 'new-chat-1' } },
        undefined,
        { kind: 'environment', environmentId: VIEW }
      )
    )
    await act(() => vi.dynamicImportSettled())
    expect(opened).toBe(true)
    expect(toastError).not.toHaveBeenCalled()
    expect(
      (useAppStore.getState().unifiedTabsByWorktree[K] ?? []).some(
        (tab) => tab.contentType === 'agent-session' && tab.entityId === 'new-chat-1'
      )
    ).toBe(true)
  })

  it('wakes connection-state subscribers when a view status probe settles after subscribing', async () => {
    setupApi()
    ownerOnHome()
    const states: string[] = []
    const unsubscribe = subscribeRuntimeHostConnectionState(VIEW, (state) => states.push(state))
    try {
      expect(states).toEqual(['checking'])
      await ensureRuntimeEnvironmentCompatible(VIEW)
      expect(states.at(-1)).toBe('connected')
    } finally {
      unsubscribe()
    }
  })

  it('treats the view as a teammate device for chat permissions, send fences, and holds', async () => {
    const api = setupApi((method) => {
      if (method === 'agentSession.send') {
        return {
          ok: true,
          value: {
            submission: {
              clientOperationId: 'msg-1',
              status: 'accepted',
              turnItemId: 'turn-1'
            },
            cursor: { seq: 1 }
          }
        }
      }
      if (method === 'settings.get' || method === 'agentSession.history') {
        throw new Error(`unexpected ${method}`)
      }
      return undefined
    })
    ownerOnHome()
    const target = { kind: 'environment' as const, environmentId: VIEW }

    await expect(readStructuredChatHostPermissionVerdict(target, 'claude')).resolves.toEqual({
      kind: 'allowed'
    })
    expect(api.sent.map((call) => call.method)).not.toContain('settings.get')

    const result = await attemptStructuredAgentSessionSend({
      entry: {
        sessionId: 'chat-1',
        clientMessageId: 'msg-1',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hello' }] },
        previewUris: [],
        queuedAt: 1,
        phase: 'sending',
        issued: false
      },
      target,
      beforeIssue: () => {},
      signal: new AbortController().signal,
      abandoned: () => false,
      reconcile: () => {}
    })
    expect(result?.kind).toBe('answered')
    expect(api.sent.map((call) => call.method)).not.toContain('agentSession.history')
    expect(api.sent.map((call) => call.method)).toContain('agentSession.send')

    const hold = renderHook(() =>
      useStructuredAgentSessionHold({ sessionId: 'chat-1', target, surface: 'pane' })
    )
    await act(async () => {})
    hold.unmount()
    await act(async () => {})
    expect(api.sent.map((call) => call.method)).not.toContain('agentSession.hold')
    expect(api.sent.map((call) => call.method)).not.toContain('agentSession.release')
  })

  it.each([
    ['remote_runtime_unavailable', 'unreachable'],
    ['internal_error', 'unverified']
  ])('fails closed when settings.get fails with %s', async (code, kind) => {
    setupApi()
    const call = window.api.runtimeEnvironments.call
    window.api.runtimeEnvironments.call = async (args) =>
      args.method === 'settings.get'
        ? { id: 'r', ok: false, error: { code, message: 'Could not read settings.' } }
        : call(args)

    await expect(
      readStructuredChatHostPermissionVerdict(
        { kind: 'environment', environmentId: 'paired-host' },
        'claude'
      )
    ).resolves.toEqual({ kind })
  })

  it('waits for contact without a timer when a chat mounts during a known outage', async () => {
    const api = setupApi((method) =>
      method === 'settings.get' ? { settings: { nativeChatPermissionMode: 'ask' } } : undefined
    )
    const environmentId = 'paired-host'
    const outage = {
      environmentId,
      pairingRevision: 1,
      sequence: 1,
      checkedAt: 1,
      status: null,
      verification: 'unavailable',
      transport: 'disconnected'
    } as const
    ownerOnHome()
    useAppStore.getState().setRuntimeEnvironments([publicRuntimeEnvironment({ id: environmentId })])
    useAppStore.getState().applyRuntimeHostStatusSnapshot(outage)

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const pane = renderHook(() =>
        useStructuredChatHostPermissionVerdict({ kind: 'environment', environmentId }, 'claude')
      )
      await act(async () => {})
      expect(pane.result.current.kind).toBe('checking')
      expect(api.sent).toHaveLength(0)
      expect(vi.getTimerCount()).toBe(0)

      await act(async () => {
        useAppStore.getState().applyRuntimeHostStatusSnapshot({
          ...outage,
          sequence: 2,
          checkedAt: 2,
          status: VIEW_STATUS,
          verification: 'verified',
          transport: 'ready'
        })
      })
      expect(pane.result.current.kind).toBe('allowed')
      expect(api.sent.filter(({ method }) => method === 'settings.get')).toHaveLength(1)
      pane.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('displays the host machine name and folder kind in the composer footer instead of the raw view id', async () => {
    setupApi()
    ownerOnHome()
    act(() => viewTeammateWorkspace(AGENT, 'acct-p', 'people-row'))
    await ensureRuntimeEnvironmentCompatible(VIEW)

    const state = useAppStore.getState()
    expect(selectExecutionHostDisplayLabel(state, teammateViewHostId(K))).toBe(
      "Owner's MacBook Pro"
    )
    const selectComposerWorkspace = createNativeChatComposerWorkspaceSelector('chat-tab-1', {
      worktreeId: K,
      runtimeEnvironmentId: VIEW
    })
    expect(selectComposerWorkspace(state)).toMatchObject({
      machine: "Owner's MacBook Pro",
      checkout: 'Helper',
      kind: 'folder'
    })
  })
})
