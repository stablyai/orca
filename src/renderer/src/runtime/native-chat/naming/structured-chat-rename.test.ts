import type * as RuntimeRpcCallModule from '../../rpc/calls/runtime-rpc-call'
import type * as RuntimeCapabilityProofModule from '../../rpc/compatibility/runtime-capability-proof'
import type * as LayoutApplySendModule from '@/runtime/workspace-layout/commands/layout-apply-send'
import type * as SonnerModule from 'sonner'
import { afterEach, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { routeTerminalTabChangesThroughLayoutOwner } from '@/store/terminals/tabs/presentation/terminal-tab-layout-owner-actions'
import { captureStructuredChatRename } from './structured-chat-rename-action'
import { renameStructuredChatTab } from './structured-chat-rename'

const host = vi.hoisted(() => {
  const calls: { target: unknown; method: string; params: unknown }[] = []
  const toasts: string[] = []
  const hooks: {
    support: boolean | 'unreachable'
    whileAsked: () => void
    whileRenaming: () => void
  } = { support: true, whileAsked: () => {}, whileRenaming: () => {} }
  return { calls, toasts, hooks }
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
    host.hooks.whileRenaming()
    return { name: null, applied: true }
  }
}))
vi.mock('../../rpc/compatibility/runtime-capability-proof', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeCapabilityProofModule>()),
  runtimeEnvironmentSupportsCapability: async () => {
    host.hooks.whileAsked()
    if (host.hooks.support === 'unreachable') {
      throw new Error('status.get timed out')
    }
    return host.hooks.support
  }
}))
// Main is not asked, so a layout-owner build's tab change runs the window's own copy at once.
vi.mock('@/runtime/workspace-layout/commands/layout-apply-send', async (importOriginal) => ({
  ...(await importOriginal<typeof LayoutApplySendModule>()),
  sendLayoutApply: () => false
}))

const WT = 'repo-1::/remote/feature'
const chat: Tab = {
  id: 'chat-tab',
  entityId: 'session-1',
  groupId: 'group-1',
  worktreeId: WT,
  executionHostId: 'runtime:env-1',
  contentType: 'agent-session',
  agentSessionAgent: 'claude',
  label: 'Old name',
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 1
}
const renamedOnHost = (name: string) => ({
  target: { kind: 'environment', environmentId: 'env-1' },
  method: 'agentSession.rename',
  params: { sessionId: 'session-1', name }
})

afterEach(() => {
  host.calls.length = 0
  host.toasts.length = 0
  host.hooks.support = true
  host.hooks.whileAsked = () => {}
  host.hooks.whileRenaming = () => {}
})

function chatStore(tab: Tab = chat) {
  const labels: [string, string | null][] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rename reads only these tabs and labels; capability and RPC are mocked.
  let state = {
    unifiedTabsByWorktree: { [WT]: [tab] },
    setTabCustomLabel: (id: string, title: string | null) => labels.push([id, title])
  } as unknown as AppState
  return {
    labels,
    get: () => state,
    // What a host frame leaves in the chat's workspace.
    show: (tabs: Tab[]) => {
      state = { ...state, unifiedTabsByWorktree: { [WT]: tabs } }
    }
  }
}

function submit(store: ReturnType<typeof chatStore>, title: string, tab: Tab = chat) {
  const kept: string[] = []
  // As the tab bar does: capture on submit, rename once the module has loaded.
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

it('renames the chat once, with the latest submission, after a host frame re-added its tab', async () => {
  const store = chatStore()
  const first = submit(store, 'First')
  const second = submit(store, 'Second')
  store.show([{ ...chat, createdAt: 2 }])

  await Promise.all([first.run(), second.run()])

  expect(host.calls).toEqual([renamedOnHost('Second')])
  expect(host.toasts).toEqual([])
})

it('sends nothing, and says so, when the chat moved host while the rename loaded', async () => {
  const store = chatStore()
  const submitted = submit(store, 'First')
  store.show([{ ...chat, executionHostId: 'runtime:env-2' }])

  await submitted.run()

  expect(host.calls).toEqual([])
  expect(host.toasts).toEqual(['error'])
})

it('sends nothing, and says so, when the chat moved host while its host was asked', async () => {
  const store = chatStore()
  host.hooks.whileAsked = () => store.show([{ ...chat, executionHostId: 'runtime:env-2' }])

  await submit(store, 'First').run()

  expect(host.calls).toEqual([])
  expect(host.toasts).toEqual(['error'])
})

it.each([
  { change: 'another chat took over the tab', tabs: [{ ...chat, entityId: 'session-2' }] },
  { change: 'the chat moved to another tab id', tabs: [{ ...chat, id: 'chat-tab:history-1' }] }
])('renames nothing, and says so, when $change', async ({ tabs }) => {
  const store = chatStore()
  const submitted = submit(store, 'First')
  store.show(tabs)

  await submitted.run()

  expect(host.calls).toEqual([])
  expect(host.toasts).toEqual(['error'])
})

it('ends quietly when the chat’s tab closed before the rename loaded', async () => {
  const store = chatStore()
  const submitted = submit(store, 'First')
  store.show([])

  await submitted.run()

  expect(host.calls).toEqual([])
  expect(host.toasts).toEqual([])
})

it.each([
  {
    owner: 'a host that did not answer',
    tab: chat,
    support: 'unreachable',
    toasts: ['warning', 'warning']
  },
  { owner: 'an older host', tab: chat, support: false, toasts: ['info'] },
  { owner: 'an SSH host', tab: { ...chat, executionHostId: 'ssh:box' }, support: true, toasts: [] }
] as const)(
  'keeps each name on the tab for $owner, telling the user as that warrants',
  async ({ tab, support, toasts }) => {
    host.hooks.support = support
    const store = chatStore(tab)
    const first = submit(store, 'First', tab)
    await first.run()
    const second = submit(store, 'Second', tab)
    await second.run()

    expect([...first.kept, ...second.kept]).toEqual(['First', 'Second'])
    expect(host.calls).toEqual([])
    expect(host.toasts).toEqual(toasts)
  }
)

it('drops a tab-only name, and says so, when another edit relabelled the tab meanwhile', async () => {
  host.hooks.support = false
  const store = chatStore()
  const submitted = submit(store, 'First')
  store.show([{ ...chat, customLabel: 'Another edit' }])

  await submitted.run()

  expect(submitted.kept).toEqual([])
  expect(host.toasts).toEqual(['error'])
})

it.each([
  { tab: 'still shows the chat', tabsWhileRenaming: [chat], toasts: ['error'] },
  { tab: 'closed meanwhile', tabsWhileRenaming: [], toasts: [] }
])(
  'reports a failed host rename only while the tab $tab',
  async ({ tabsWhileRenaming, toasts }) => {
    const store = chatStore()
    host.hooks.whileRenaming = () => {
      store.show(tabsWhileRenaming)
      throw new Error('runtime unavailable')
    }

    await submit(store, 'First').run()

    expect(host.calls).toEqual([renamedOnHost('First')])
    expect(host.toasts).toEqual(toasts)
  }
)

it('keeps a layout-owner build’s tab-only name without renaming the chat a second time', async () => {
  host.hooks.support = false
  const store = chatStore()
  const reentered: string[] = []
  let landed = () => {}
  const settled = new Promise<void>((resolve) => {
    landed = resolve
  })
  const actions: Parameters<typeof routeTerminalTabChangesThroughLayoutOwner>[0] = {
    setTabCustomTitle: (tabId) => {
      reentered.push(tabId)
      landed()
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
        landed()
      }
    }
  }

  routeTerminalTabChangesThroughLayoutOwner(actions, get).setTabCustomTitle(chat.id, 'Name', {
    recordInteraction: false
  })
  await settled
  await new Promise((resolve) => setTimeout(resolve, 0))

  expect(reentered).toEqual([])
  expect(store.labels).toEqual([[chat.id, 'Name']])
  expect(host.toasts).toEqual(['info'])
})
