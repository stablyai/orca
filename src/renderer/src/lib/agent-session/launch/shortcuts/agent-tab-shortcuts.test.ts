// Race: a version recheck publishes an early snapshot, then its stream drops before the checked one.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { STRUCTURED_AGENT_SESSION_AVAILABILITY_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import type { AgentSessionChatProgram } from '#shared/agent-session/agent-discovery/agent-session-agent-availability'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import {
  readNewAgentTabDefault,
  resolveTerminalAgentTabShortcut
} from '@/components/terminal/keyboard-shortcuts/terminal-agent-tab-shortcut'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import type { RuntimeRpcSubscriptionHandlers } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import { useAppStore } from '@/store'
import {
  resolveDefaultAgentForNewTab,
  resolveDefaultAgentForWorktree,
  resolveDefaultAgentForWorktreeNewTab
} from './agent-tab-shortcuts'

const streams = vi.hoisted((): RuntimeRpcSubscriptionHandlers[] => [])

vi.mock('@/runtime/rpc/subscriptions/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: async (
    _target: unknown,
    _method: string,
    _params: unknown,
    handlers: RuntimeRpcSubscriptionHandlers
  ) => {
    streams.push(handlers)
    return { unsubscribe: () => {} }
  }
}))

beforeEach(() => {
  setLocalRuntimeCapabilitiesForTests([
    STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
    STRUCTURED_AGENT_SESSION_AVAILABILITY_RUNTIME_CAPABILITY
  ])
})

afterEach(() => {
  streams.length = 0
  setLocalRuntimeCapabilitiesForTests(null)
  useAppStore.setState(useAppStore.getInitialState(), true)
})

type Selector = typeof resolveDefaultAgentForWorktree

const codexFrame = (chatProgram: AgentSessionChatProgram) => ({
  type: 'availability',
  agents: [{ agent: 'codex', state: 'available', chatProgram }]
})

function useDefaultAgent(defaultTuiAgent: TuiAgent | 'blank'): void {
  useAppStore.setState({
    settings: { ...getDefaultSettings('/tmp'), defaultTuiAgent, agentDefaultSurface: 'chat' },
    localDetectedAgentIdsByContext: { host: ['claude'] },
    ensureDetectedAgents: async () => ['claude'],
    readLocalAgentInventory: () => ({ ids: ['claude'], state: 'successful' })
  })
}

async function pickAsRecheckDrops(
  select: Selector,
  settled: AgentSessionChatProgram,
  provisional: AgentSessionChatProgram
): Promise<TuiAgent | null> {
  const picked = select(useAppStore.getState, FLOATING_TERMINAL_WORKTREE_ID)
  await vi.waitFor(() => expect(streams).toHaveLength(1))
  streams[0].onEvent(codexFrame(settled))
  streams[0].onEvent({ ...codexFrame(provisional), versionsPending: true })
  streams[0].onClose()
  return picked
}

async function pickFromRetainedSnapshots(select: Selector): Promise<TuiAgent | null> {
  const picked = select(useAppStore.getState, FLOATING_TERMINAL_WORKTREE_ID)
  await vi.waitFor(() => expect(streams).toHaveLength(2))
  streams[1].onClose()
  return picked
}

it.each([
  ['new tab', resolveDefaultAgentForWorktreeNewTab],
  ['workspace', resolveDefaultAgentForWorktree]
])('%s default follows settled availability, also once its stream closed', async (_, select) => {
  useDefaultAgent('codex')
  expect(await pickAsRecheckDrops(select, 'installable', 'missing')).toBe('codex')
  expect(await pickFromRetainedSnapshots(select)).toBe('codex')
})

it('launches New Agent from the retained settled snapshot while its label reads the early one', async () => {
  useDefaultAgent('codex')
  await pickAsRecheckDrops(resolveDefaultAgentForWorktreeNewTab, 'installable', 'missing')
  const store = useAppStore.getState()
  const pick = {
    defaultTuiAgent: 'codex',
    detectedAgentIds: ['claude'],
    disabledTuiAgents: [],
    chatIn: { store, worktreeId: FLOATING_TERMINAL_WORKTREE_ID }
  } satisfies Parameters<typeof resolveDefaultAgentForNewTab>[0]
  expect(resolveDefaultAgentForNewTab({ ...pick, settledOnly: true })).toBe('codex')
  expect(resolveDefaultAgentForNewTab(pick)).toBe('claude')

  expect(readNewAgentTabDefault(store, FLOATING_TERMINAL_WORKTREE_ID)).toBe('claude')
  expect(
    resolveTerminalAgentTabShortcut({
      activeWorktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      keybindings: {},
      matchShortcut: (actionId) => actionId === 'tab.newAgent'
    })
  ).toEqual({ actionId: 'tab.newAgent', agent: 'codex' })
})

it('keeps a blank default blank for a workspace and auto-picks for a new tab', async () => {
  useDefaultAgent('blank')
  expect(await pickAsRecheckDrops(resolveDefaultAgentForWorktree, 'installable', 'missing')).toBe(
    null
  )
  expect(await pickFromRetainedSnapshots(resolveDefaultAgentForWorktreeNewTab)).toBe('claude')
})
