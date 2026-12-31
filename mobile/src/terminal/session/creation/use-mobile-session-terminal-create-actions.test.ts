import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { MobileSessionTab } from '../../../session/tabs/mobile-session-tabs'
import { mountFixture } from '../../../test-support/mount-fixture'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { MobileSessionTerminalCreateScope } from './mobile-session-terminal-create-scope'
import { useMobileSessionTerminalCreateActions } from './use-mobile-session-terminal-create-actions'

const requestCreate = vi.fn()
const findLost = vi.fn()

vi.mock('../../../platform/haptics/haptics', () => ({
  triggerError: vi.fn(),
  triggerSelection: vi.fn()
}))
vi.mock('../../../components/host-connection/host-protocol-gates-context', () => ({
  useOptionalHostProtocolGates: () => null
}))
vi.mock('../../../host-update-notice/HostUpdateNotice', () => ({
  useHostUpdateToast: () => 'Update Orca on your computer.'
}))
vi.mock('./use-mobile-terminal-create-route-owner', () => ({
  useMobileTerminalCreateRouteOwner: () => () => ({
    isRouteCurrent: () => true,
    isCurrent: () => true
  })
}))
vi.mock('./mobile-session-terminal-create-request', () => ({
  requestMobileSessionTerminalCreate: (...args: unknown[]) => requestCreate(...args)
}))
vi.mock('./lost-created-terminal', () => ({
  findLostCreatedTerminal: (...args: unknown[]) => findLost(...args)
}))
vi.mock('./pending-terminal-tab', () => ({
  showPendingTerminal: () => () => {}
}))
vi.mock('./open-created-terminal', () => ({
  openCreatedTerminal: vi.fn()
}))
vi.mock('../../../storage/session-view-preferences', () => ({
  hostViewModeForNewAgentTab: vi.fn(async () => undefined)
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
  findLost.mockResolvedValueOnce(recovered)

  const switchTab = vi.fn()
  const onTerminalTab = vi.fn()
  const scope = mountFixture<MobileSessionTerminalCreateScope>({
    route: { worktreeId: 'w-1' },
    workspace: { worktreeHostId: 'local' },
    connection: { client: mountFixture<RpcClient>({}), hostCapabilities: [] },
    connectionRefs: { deviceTokenRef: { current: 'dev-1' } },
    tabState: {
      activeSessionTabId: 'tab-0',
      sessionTabsRef: { current: [] },
      tabSwitchSeqRef: { current: 1 }
    },
    creation: {
      creatingTerminalRef: { current: null },
      setCreating: vi.fn(),
      setCreateError: vi.fn()
    },
    selection: {
      pendingSelectionRef: { current: null },
      switchSessionTabRef: { current: switchTab }
    },
    feedback: {
      scheduleDelayedAction: vi.fn(),
      showToast: vi.fn()
    },
    tabReconciliation: {
      fetchSessionTabs: vi.fn(async () => {})
    },
    nativeChat: {
      nativeChatController: {
        setTabView: vi.fn()
      }
    }
  })

  let handleCreateTerminal!: ReturnType<
    typeof useMobileSessionTerminalCreateActions
  >['handleCreateTerminal']
  const Harness = (): null => {
    ;({ handleCreateTerminal } = useMobileSessionTerminalCreateActions(scope))
    return null
  }
  let renderer!: ReactTestRenderer
  act(() => {
    renderer = create(createElement(Harness))
  })
  try {
    await act(async () => {
      await handleCreateTerminal(undefined, {
        startupCommand: 'npm i -g @google/gemini-cli',
        startupCommandDelivery: 'shell-ready',
        terminalView: true,
        onTerminalTab
      })
    })
    expect(onTerminalTab).toHaveBeenCalledTimes(1)
    expect(onTerminalTab).toHaveBeenCalledWith('tab-recovered-1')
    expect(switchTab).toHaveBeenCalledWith(recovered)
  } finally {
    act(() => renderer.unmount())
  }
})
