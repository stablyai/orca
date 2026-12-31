import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { MobileSessionActiveContentController } from '../../mobile-session-active-content-controller'
import { useMobileAgentInstall, type MobileAgentInstall } from './use-mobile-agent-install'

const state: {
  active: boolean
  phase: string | undefined
  program: 'missing' | 'available'
} = {
  active: true,
  phase: undefined,
  program: 'missing'
}
const inspectRequest = vi.fn(async () => ({}))
const refreshRequest = vi.fn(async () => ({}))
const availabilityListeners = new Set<() => void>()
let snapshot: { state: 'received'; byAgent: Map<string, { chatProgram: string }> } = {
  state: 'received',
  byAgent: new Map([['gemini', { chatProgram: 'missing' }]])
}

vi.mock('../../../hooks/use-now', () => ({ useAppActive: () => state.active }))
vi.mock('../../../platform/haptics/haptics', () => ({ triggerError: vi.fn() }))
vi.mock('../../../platform/external-links/external-link', () => ({ openExternalLink: vi.fn() }))
vi.mock('../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../../../components/host-connection/host-protocol-gates-context', () => ({
  useOptionalHostProtocolGates: () => ({ hostPlatform: 'darwin' })
}))
vi.mock('../../../worktree/execution-hosts/use-route-capability', () => ({
  useRouteCapability: () => true
}))
vi.mock('../agent-session/use-mobile-structured-session-host-execution', () => ({
  useMobileStructuredSessionHostExecutionPhase: () => state.phase
}))
vi.mock('../agent-session/mobile-structured-agent-availability-feed', () => ({
  useMobileStructuredAgentAvailability: () => ({
    state: 'received',
    byAgent: new Map([['gemini', { chatProgram: state.program }]])
  }),
  mobileStructuredAgentAvailabilityFeed: () => ({
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      availabilityListeners.add(listener)
      return () => availabilityListeners.delete(listener)
    }
  })
}))
vi.mock('../agent-session/use-mobile-registered-agent', () => ({
  useMobileRegisteredAgent: () => ({})
}))
vi.mock('../native-chat-terminal-runner', () => ({
  nativeChatTerminalRunner: () => (_command: string, onCreated: (tabId: string) => void) =>
    onCreated('tab-1')
}))
vi.mock('../../../terminal/host-operations/mobile-terminal-operations', () => ({
  terminalProcessInspect: {
    request: () => inspectRequest(),
    interpret: () => ({})
  }
}))
vi.mock('../../agent-launch/mobile-agent-detection-operations', () => ({
  preflightRefreshAgentsRead: {
    request: () => refreshRequest(),
    interpret: () => {}
  }
}))
vi.mock('#shared/terminal/pty/lifecycle/agent-installer-progress', () => ({
  agentInstallerProgress: () => 'running'
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test controller supplies only fields read by useMobileAgentInstall.
const controller = {
  connection: { client: {} },
  route: { worktreeId: 'w-1' },
  selection: {},
  nativeChat: {
    nativeChatController: {
      showNativeChat: true,
      nativeChatStructured: true,
      nativeChatAgent: 'gemini'
    }
  },
  tabState: { sessionTabs: [{ id: 'tab-1', type: 'terminal', terminal: 'term-1' }] }
} as unknown as MobileSessionActiveContentController

afterEach(() => {
  vi.useRealTimers()
  inspectRequest.mockClear()
  refreshRequest.mockClear()
  availabilityListeners.clear()
})

it('stops polling when switching to a ready chat and re-arms on return to missing view', async () => {
  vi.useFakeTimers()
  state.active = true
  state.phase = undefined
  state.program = 'missing'
  snapshot = { state: 'received', byAgent: new Map([['gemini', { chatProgram: 'missing' }]]) }

  const latest: { card: MobileAgentInstall | null } = { card: null }
  const View = (): null => {
    latest.card = useMobileAgentInstall(controller)
    return null
  }
  let renderer: ReactTestRenderer | undefined
  const rerender = async (): Promise<void> => {
    await act(async () => {
      if (renderer) {
        renderer.update(createElement(View))
      } else {
        renderer = create(createElement(View))
      }
    })
  }

  await rerender()
  snapshot = { state: 'received', byAgent: new Map([['gemini', { chatProgram: 'missing' }]]) }
  await act(async () => {
    availabilityListeners.forEach((listener) => listener())
  })
  expect(latest.card?.card.working).toBe(false)

  await act(async () => {
    latest.card!.act()
  })
  expect(latest.card?.card.working).toBe(true)
  expect(vi.getTimerCount()).toBe(1)

  await act(async () => {
    await vi.advanceTimersByTimeAsync(3_000)
  })
  expect(inspectRequest).toHaveBeenCalledTimes(1)

  // Switching to a ready chat clears the polling interval without dropping the running install.
  state.phase = 'ready'
  await rerender()
  expect(latest.card).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000)
  })
  expect(inspectRequest).toHaveBeenCalledTimes(1)

  // Returning to the missing-agent view restores the running card and re-arms polling.
  state.phase = undefined
  await rerender()
  expect(latest.card?.card.working).toBe(true)
  expect(vi.getTimerCount()).toBe(1)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3_000)
  })
  expect(inspectRequest).toHaveBeenCalledTimes(2)

  // Becoming available clears the running install record and stops polling.
  state.program = 'available'
  await rerender()
  await rerender()
  expect(latest.card).toBeNull()
  expect(vi.getTimerCount()).toBe(0)

  act(() => renderer?.unmount())
})
