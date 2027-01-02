// @vitest-environment happy-dom
// A saved Chat or CLI choice must survive Set all when its agent cannot open the other way, and a
// paired computer that restarts must not leave its chat answers stale.
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RUNTIME_CAPABILITIES } from '#shared/remote-runtime/protocol/protocol-version'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { AgentSessionAgentAvailability } from '#shared/agent-session/agent-discovery/agent-session-agent-availability'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { RuntimeRpcSubscriptionHandlers } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { useAppStore } from '@/store/index'
import {
  AppStateViewContext,
  createPausedAppStateView
} from '@/store/retained-views/app-state-view'
import {
  agentsKeepingOwnSurface,
  buildAgentOpensAs,
  followAgentDefaultSurface
} from '../native-chat-provider-choice'
import { useChatProgramFacts } from './host-chat-program-acquisition'
import { usePairedComputerAgents } from './paired-computer-agents'

type Computer = { clis: TuiAgent[]; chats: AgentSessionAgentAvailability[] }
const rpc = vi.hoisted(() => ({ call: vi.fn(), subscribe: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<object>()),
  callRuntimeRpc: rpc.call
}))
vi.mock('@/runtime/rpc/subscriptions/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: rpc.subscribe
}))

const computers: Record<string, Computer> = {}
const asked: string[] = []
const nameOf = (target: RuntimeClientTarget) =>
  target.kind === 'environment' ? target.environmentId : 'here'
const chat = (agent: TuiAgent): AgentSessionAgentAvailability => ({
  agent,
  state: 'available',
  chatProgram: 'available'
})
const connect = (id: string, runtimeId = id) =>
  useAppStore.getState().setRuntimeEnvironmentStatus(id, {
    status: createCompatibleRuntimeStatusResponse(runtimeId).result,
    checkedAt: 1
  })
const pair = (...rows: [id: string, pairingRevision: number][]) =>
  useAppStore
    .getState()
    .setRuntimeEnvironments(
      rows.map(([id, pairingRevision]) => publicRuntimeEnvironment({ id, pairingRevision }))
    )
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
const saved = () => useAppStore.getState().settings?.nativeChatProviders
const updateSettings = (updates: Partial<GlobalSettings>) => {
  useAppStore.setState(({ settings }) => ({ settings: settings && { ...settings, ...updates } }))
}

function prefer(overrides: Partial<GlobalSettings>, nativeClis: TuiAgent[] | null): GlobalSettings {
  const settings = { ...getDefaultSettings('/home/me'), ...overrides }
  useAppStore.setState({ settings })
  // A settings change drops this list, so it goes in after.
  useAppStore.setState({
    localDetectedAgentIdsByContext: nativeClis ? { host: nativeClis } : {}
  })
  return settings
}

const settingsPage = (wrapper?: (props: { children: ReactNode }) => ReactNode) =>
  renderHook(
    () => {
      useChatProgramFacts({ kind: 'floating' })
      return usePairedComputerAgents()
    },
    { wrapper }
  )

beforeEach(() => {
  setLocalRuntimeCapabilitiesForTests([...RUNTIME_CAPABILITIES])
  asked.length = 0
  computers.here = { clis: [], chats: [] }
  rpc.call.mockImplementation(async (target: RuntimeClientTarget, method: string) => {
    const id = nameOf(target)
    asked.push(`${id} ${method}`)
    switch (method) {
      case 'status.get':
        return createCompatibleRuntimeStatusResponse(id).result
      case 'preflight.detectAgents':
        return computers[id]!.clis
      default:
        return { agents: computers[id]!.chats.map(({ agent }) => ({ agent, capabilities: {} })) }
    }
  })
  rpc.subscribe.mockImplementation(
    async (
      target: RuntimeClientTarget,
      _method: string,
      _params: unknown,
      handlers: RuntimeRpcSubscriptionHandlers
    ) => {
      const id = nameOf(target)
      asked.push(`${id} opened`)
      handlers.onEvent({ type: 'availability', agents: computers[id]!.chats })
      return { unsubscribe: () => void asked.push(`${id} closed`) }
    }
  )
})

afterEach(() => {
  cleanup()
  setLocalRuntimeCapabilitiesForTests(null)
  pair()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('keeps a saved Chat through Set all to Terminal when no computer has the CLI', async () => {
  // Claude is off here and only chats on the paired computer; Codex only chats here.
  computers.here = { clis: [], chats: [chat('codex')] }
  computers.chats = { clis: [], chats: [chat('claude')] }
  pair(['chats', 1])
  connect('chats')
  const choices = { claude: true, codex: true }
  const settings = prefer(
    {
      agentDefaultSurface: 'terminal',
      nativeChatProviders: choices,
      disabledTuiAgents: ['claude']
    },
    []
  )
  const { result } = settingsPage()
  await waitFor(() => expect([...result.current]).toEqual(['chat:claude']))
  await settle()

  expect(agentsKeepingOwnSurface(settings, 'terminal')).toEqual([])
  await followAgentDefaultSurface({
    agents: ['claude', 'codex'],
    surface: 'terminal',
    fallbackSettings: settings,
    updateSettings
  })
  expect(saved()).toEqual(choices)
})

it('takes Chat and CLI from separate computers, never Chat from a CLI, and checks the click again', async () => {
  computers.refuses = {
    clis: ['claude'],
    chats: [{ agent: 'claude', state: 'refused', reason: 'too-old', chatProgram: 'available' }]
  }
  computers.chats = { clis: [], chats: [chat('claude')] }
  pair(['refuses', 1], ['chats', 1])
  connect('refuses')
  const settings = prefer(
    { agentDefaultSurface: 'chat', nativeChatProviders: {}, disabledTuiAgents: ['claude'] },
    null
  )
  const { result } = settingsPage()
  const choice = () =>
    buildAgentOpensAs({
      agent: 'claude',
      cliDetected: null,
      chatProgramHere: false,
      paired: result.current,
      settings,
      updateSettings
    })
  await waitFor(() => expect([...result.current]).toEqual(['cli:claude']))
  await settle()
  expect(choice()).toBeUndefined()

  act(() => connect('chats'))
  await waitFor(() => expect(choice()).toMatchObject({ cliMissing: false, disabled: false }))
  const stale = choice()!

  act(() => pair(['chats', 1]))
  // This computer's own agents are still unknown, so nothing proves a CLI.
  expect(choice()).toMatchObject({ cliMissing: true })
  stale.onChange('cli')
  await settle()
  expect(saved()).toEqual({})
})

it('follows each computer through a restart and a new pairing without asking the others', async () => {
  computers.studio = { clis: [], chats: [chat('claude')] }
  computers.laptop = { clis: [], chats: [] }
  prefer({}, [])
  pair(['studio', 1], ['laptop', 1])
  connect('studio')
  const shown = settingsPage()
  await settle()
  const studio = () => asked.filter((entry) => entry.startsWith('studio'))
  expect(studio()).toContain('studio opened')

  asked.length = 0
  act(() => connect('laptop'))
  await settle()
  expect(asked).toContain('laptop preflight.detectAgents')
  expect(studio()).toEqual([])

  computers.studio.chats = [chat('codex')]
  asked.length = 0
  act(() => connect('studio', 'restarted'))
  await settle()
  expect(studio()).toEqual(expect.arrayContaining(['studio opened', 'studio closed']))
  expect([...shown.result.current]).toEqual(['chat:codex'])
  expect(asked.some((entry) => entry.startsWith('laptop'))).toBe(false)

  asked.length = 0
  act(() => pair(['studio', 2], ['laptop', 1]))
  act(() => connect('studio', 'restarted'))
  await settle()
  expect(studio()).toContain('studio opened')

  shown.unmount()
  await settle()
  asked.length = 0
  const paused = createPausedAppStateView()
  settingsPage(({ children }) =>
    createElement(AppStateViewContext.Provider, { value: paused }, children)
  )
  await settle()
  expect(asked).toEqual([])
})
