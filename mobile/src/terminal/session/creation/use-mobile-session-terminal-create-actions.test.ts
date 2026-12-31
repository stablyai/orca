import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { MobileSessionTab } from '../../../session/tabs/mobile-session-tabs'
import { mountFixture } from '../../../test-support/mount-fixture'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { MobileSessionTerminalCreateScope } from './mobile-session-terminal-create-scope'
import { useMobileSessionTerminalCreateActions } from './use-mobile-session-terminal-create-actions'

const [requestCreate, findLost] = [vi.fn(), vi.fn()]
vi.mock('../../../platform/haptics/haptics', () => ({
  triggerError: vi.fn(),
  triggerSelection: vi.fn()
}))
vi.mock('../../../components/host-connection/host-protocol-gates-context', () => ({
  useOptionalHostProtocolGates: () => null
}))
vi.mock('../../../host-update-notice/HostUpdateNotice', () => ({ useHostUpdateToast: () => '' }))
vi.mock('./use-mobile-terminal-create-route-owner', () => ({
  useMobileTerminalCreateRouteOwner: () => () => ({
    isRouteCurrent: () => true,
    isCurrent: () => true
  })
}))
vi.mock('./mobile-session-terminal-create-request', () => ({
  requestMobileSessionTerminalCreate: (...a: unknown[]) => requestCreate(...a)
}))
vi.mock('./lost-created-terminal', () => ({
  findLostCreatedTerminals: (...a: unknown[]) => findLost(...a)
}))
vi.mock('./pending-terminal-tab', () => ({ showPendingTerminal: () => () => {} }))
vi.mock('./open-created-terminal', () => ({ openCreatedTerminal: vi.fn() }))
vi.mock('../../../storage/session-view-preferences', () => ({
  hostViewModeForNewAgentTab: async () => undefined
}))

afterEach(() => {
  requestCreate.mockReset()
  findLost.mockReset()
})

it('invokes onTerminalTab when uniquely recovering a created terminal after a lost reply', async () => {
  const recovered: MobileSessionTab = {
    id: 'tab-recovered-1',
    type: 'terminal',
    title: 'Terminal',
    isActive: false,
    terminal: 'term-recovered-1'
  }
  requestCreate.mockRejectedValueOnce(new Error('connection lost'))
  findLost.mockResolvedValueOnce([recovered])
  const [fn, ref, switchTab, onTerminalTab] = [
    vi.fn,
    <T>(current: T) => ({ current }),
    vi.fn(),
    vi.fn()
  ]
  const scope = mountFixture<MobileSessionTerminalCreateScope>({
    route: { worktreeId: 'w-1' },
    workspace: { worktreeHostId: 'local' },
    connection: { client: mountFixture<RpcClient>({}), hostCapabilities: [] },
    connectionRefs: { deviceTokenRef: ref('dev-1') },
    tabState: { activeSessionTabId: 'tab-0', sessionTabsRef: ref([]), tabSwitchSeqRef: ref(1) },
    creation: { creatingTerminalRef: ref(null), setCreating: fn(), setCreateError: fn() },
    selection: { pendingSelectionRef: ref(null), switchSessionTabRef: ref(switchTab) },
    feedback: { scheduleDelayedAction: fn(), showToast: fn() },
    tabReconciliation: { fetchSessionTabs: fn(async () => {}) },
    nativeChat: { nativeChatController: { setTabView: fn() } }
  })
  let run!: ReturnType<typeof useMobileSessionTerminalCreateActions>['handleCreateTerminal']
  const Harness = () => (
    (run = useMobileSessionTerminalCreateActions(scope).handleCreateTerminal),
    null
  )
  let tr!: ReactTestRenderer
  act(() => void (tr = create(createElement(Harness))))
  try {
    await act(async () => {
      await run(undefined, {
        startupCommand: 'npm i -g @google/gemini-cli',
        startupCommandDelivery: 'shell-ready',
        terminalView: true,
        onTerminalTab
      })
    })
    expect(onTerminalTab).toHaveBeenCalledTimes(1)
    expect(onTerminalTab).toHaveBeenCalledWith('tab-recovered-1', 'term-recovered-1')
    expect(switchTab).toHaveBeenCalledWith(recovered)
  } finally {
    act(() => tr.unmount())
  }
})
