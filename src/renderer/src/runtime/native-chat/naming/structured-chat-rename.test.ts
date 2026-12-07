import type * as RuntimeRpcCallModule from '../../rpc/calls/runtime-rpc-call'
import type * as RuntimeCapabilityProofModule from '../../rpc/compatibility/runtime-capability-proof'
import type * as LocalRuntimeCapabilitiesModule from '../../hosts/capabilities/local-runtime-capabilities'
import type * as LayoutApplySendModule from '@/runtime/workspace-layout/commands/layout-apply-send'
import type * as SonnerModule from 'sonner'
import { afterEach, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'
import { STRUCTURED_AGENT_SESSION_RENAME_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { routeTerminalTabChangesThroughLayoutOwner } from '@/store/terminals/tabs/presentation/terminal-tab-layout-owner-actions'
import { captureStructuredChatRename } from './structured-chat-rename-action'
import { renameStructuredChatTab } from './structured-chat-rename'

const host = vi.hoisted(() => {
  const calls: { target: unknown; method: string; params: unknown }[] = []
  const toasts: string[] = []
  const state: {
    support: boolean | 'unreachable'
    localCapabilities: string[] | null
    whileAsked: () => void
    whileRenaming: () => void
  } = {
    support: true,
    localCapabilities: ['agent-session.structured.rename.v1'],
    whileAsked: () => {},
    whileRenaming: () => {}
  }
  return { calls, toasts, state }
})

vi.mock('sonner', async (importOriginal) => ({
  ...(await importOriginal<typeof SonnerModule>()),
  toast: {
    error: () => host.toasts.push('error'),
    warning: () => host.toasts.push('warning'),
    info: () => host.toasts.push('info')
  }
}))
vi.mock('../../rpc/calls/runtime-rpc-call', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeRpcCallModule>()),
  callRuntimeRpc: async (target: unknown, method: string, params: unknown) => {
    host.calls.push({ target, method, params })
    host.state.whileRenaming()
    return { name: null, applied: true }
  }
}))
vi.mock('../../rpc/compatibility/runtime-capability-proof', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeCapabilityProofModule>()),
  runtimeEnvironmentSupportsCapability: async () => {
    host.state.whileAsked()
    if (host.state.support === 'unreachable') {
      throw new Error('status.get timed out')
    }
    return host.state.support
  }
}))
vi.mock('../../hosts/capabilities/local-runtime-capabilities', async (importOriginal) => ({
  ...(await importOriginal<typeof LocalRuntimeCapabilitiesModule>()),
  readLocalRuntimeCapabilitiesOrUnknown: () => host.state.localCapabilities,
  ensureLocalRuntimeCapabilities: async () => host.state.localCapabilities
}))
vi.mock('@/runtime/workspace-layout/commands/layout-apply-send', async (importOriginal) => ({
  ...(await importOriginal<typeof LayoutApplySendModule>()),
  sendLayoutApply: () => false
}))

const WT = 'repo-1::/remote/feature'
const remoteChat: Tab = {
  id: 'chat-tab',
  entityId: 'session-1',
  groupId: 'group-1',
  worktreeId: WT,
  executionHostId: 'runtime:env-1',
  contentType: 'agent-session',
  agentSessionAgent: 'antigravity',
  label: 'Old name',
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 1
}

afterEach(() => {
  host.calls.length = 0
  host.toasts.length = 0
  host.state.support = true
  host.state.localCapabilities = [STRUCTURED_AGENT_SESSION_RENAME_RUNTIME_CAPABILITY]
  host.state.whileAsked = () => {}
  host.state.whileRenaming = () => {}
})

function chatStore(tab: Tab = remoteChat) {
  const labels: [string, string | null][] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rename reads only unifiedTabsByWorktree and setTabCustomLabel.
  let state = {
    unifiedTabsByWorktree: { [tab.worktreeId]: [tab] },
    setTabCustomLabel: (id: string, title: string | null) => labels.push([id, title])
  } as unknown as AppState
  return {
    labels,
    get: () => state,
    show: (tabs: Tab[]) => {
      state = { ...state, unifiedTabsByWorktree: { [tab.worktreeId]: tabs } }
    }
  }
}

function submit(store: ReturnType<typeof chatStore>, title: string, tab: Tab = remoteChat) {
  const kept: string[] = []
  const action = captureStructuredChatRename(store.get, tab)
  const run = () =>
    renameStructuredChatTab(
      store.get,
      tab,
      title,
      { recordInteraction: false },
      () => kept.push(title),
      action
    )
  return { run, kept }
}

it('renames once with the latest submission even after a host frame rebuilds createdAt', async () => {
  const store = chatStore()
  const first = submit(store, 'First')
  const second = submit(store, 'Second')
  store.show([{ ...remoteChat, createdAt: 2 }])

  await Promise.all([first.run(), second.run()])

  expect(host.calls).toEqual([
    {
      target: { kind: 'environment', environmentId: 'env-1' },
      method: 'agentSession.rename',
      params: { sessionId: 'session-1', name: 'Second' }
    }
  ])
  expect(host.toasts).toEqual([])
})

it('sends agentSession.rename for non-canonical runtime host IDs, local chats, and folder workspaces', async () => {
  const wslTab: Tab = {
    ...remoteChat,
    worktreeId: 'folder:ws-1',
    executionHostId: 'runtime:wsl:Ubuntu'
  }
  const wslStore = chatStore(wslTab)
  await submit(wslStore, 'WSL chat', wslTab).run()

  const localTab: Tab = { ...remoteChat, executionHostId: 'local' }
  const localStore = chatStore(localTab)
  await submit(localStore, 'Local chat', localTab).run()

  expect(host.calls).toEqual([
    {
      target: { kind: 'environment', environmentId: 'wsl:Ubuntu' },
      method: 'agentSession.rename',
      params: { sessionId: 'session-1', name: 'WSL chat' }
    },
    {
      target: { kind: 'local' },
      method: 'agentSession.rename',
      params: { sessionId: 'session-1', name: 'Local chat' }
    }
  ])
  expect(host.toasts).toEqual([])
})

it('blocks cross-host rename and surfaces an error when the tab changes host or session mid-flight', async () => {
  const store = chatStore()
  host.state.whileAsked = () => store.show([{ ...remoteChat, executionHostId: 'runtime:env-2' }])

  await submit(store, 'Wrong host').run()

  expect(host.calls).toEqual([])
  expect(host.toasts).toEqual(['error'])
})

it('stops quietly when the tab closes before the rename reaches the host', async () => {
  const store = chatStore()
  const submitted = submit(store, 'Closed')
  store.show([])

  await submitted.run()

  expect(host.calls).toEqual([])
  expect(host.toasts).toEqual([])
})

it('fails visibly without writing a local tab alias when host capability cannot be verified', async () => {
  host.state.support = 'unreachable'
  const store = chatStore()
  const submitted = submit(store, 'Unreachable')

  await submitted.run()

  expect(host.calls).toEqual([])
  expect(submitted.kept).toEqual([])
  expect(host.toasts).toEqual(['error'])
})

it('keeps window-local alias on an older host without re-entering host rename through layout-owner fallback', async () => {
  host.state.support = false
  const store = chatStore()
  const reentered: string[] = []
  let resolveLanded = () => {}
  const landed = new Promise<void>((resolve) => {
    resolveLanded = resolve
  })
  const actions: Parameters<typeof routeTerminalTabChangesThroughLayoutOwner>[0] = {
    setTabCustomTitle: (tabId) => {
      reentered.push(tabId)
      resolveLanded()
    },
    setTabColor: () => {},
    setAiVaultTabTitle: () => {},
    setGeneratedTabTitleFromAgentPrompt: () => {},
    setGeneratedTabTitlesFromAgentPrompts: () => {},
    clearTabLaunchAgent: () => {}
  }
  const get = () => {
    const state = store.get()
    return {
      ...state,
      setTabCustomLabel: (id: string, title: string | null) => {
        state.setTabCustomLabel(id, title)
        resolveLanded()
      }
    }
  }

  const routed = routeTerminalTabChangesThroughLayoutOwner(actions, get)
  routed.setTabCustomTitle(remoteChat.id, 'Older host 1', { recordInteraction: false })
  await landed
  await new Promise((resolve) => setTimeout(resolve, 0))

  expect(reentered).toEqual([])
  expect(store.labels).toEqual([[remoteChat.id, 'Older host 1']])
  expect(host.calls).toEqual([])
  expect(host.toasts).toEqual(['info'])
})
