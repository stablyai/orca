import { createElement, useEffect, type ReactElement, type ReactNode } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  RemoteServerUpdaterSnapshot,
  RemoteServerUpdateSupport
} from '../../../../../src/shared/remote-runtime/host-catalog/remote-server-update'
import type { RemoteServerUpdateEntry } from '../../../../../src/shared/remote-runtime/host-updates/remote-server-update-entry'
import type { MobileRelayHost } from '../../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import {
  REMOTE_SERVER_UPDATE_CAPABILITY,
  REMOTE_SERVER_UPDATE_MOBILE_CAPABILITY
} from '../../../../../src/shared/remote-runtime/host-catalog/remote-server-update'
import { MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY } from '../../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { HostUpdateSupport } from '../../../transport/connection/host-status-gates'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { HostOrcaUpdate } from './host-orca-update'
import { HostOrcaUpdateSheet } from './HostOrcaUpdateSheet'
import { useHostServerUpdates } from './HostServerUpdateRows'
import { HostUpdatesSection } from './HostUpdatesSection'

const mocks = vi.hoisted(
  (): {
    gates: {
      desktopAppVersion: string | null
      hostCapabilities: readonly string[]
      hostUpdateSupport: HostUpdateSupport | undefined
    }
    orcaByKey: Map<string, HostOrcaUpdate>
    relayHosts: MobileRelayHost[]
  } => ({
    gates: {
      desktopAppVersion: '1.4.270',
      hostCapabilities: [],
      hostUpdateSupport: undefined
    },
    orcaByKey: new Map<string, HostOrcaUpdate>(),
    relayHosts: []
  })
)

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios }
}))
vi.mock('expo-router', () => ({
  useFocusEffect: (effect: () => void | (() => void)) => {
    useEffect(effect, [effect])
  }
}))
vi.mock('lucide-react-native', () => ({
  Check: 'Check',
  CircleAlert: 'CircleAlert',
  CircleCheck: 'CircleCheck',
  Info: 'Info',
  Server: 'Server',
  SquareTerminal: 'SquareTerminal',
  WifiOff: 'WifiOff'
}))
vi.mock('../../../components/bottom-drawer/BottomDrawer', () => ({
  BottomDrawer: ({ visible, children }: { visible: boolean; children: ReactNode }) =>
    visible ? createElement('BottomDrawer', null, children) : null
}))
vi.mock('../../../components/feedback/MobileStateView', () => ({
  MobileStateView: (props: Record<string, unknown>) => createElement('MobileStateView', props)
}))
vi.mock('../../../components/nav-bar/SheetHeader', () => ({
  SheetHeader: (props: Record<string, unknown>) => createElement('SheetHeader', props)
}))
vi.mock('../../../components/sheets/SheetPrimaryButton', () => ({
  SheetPrimaryButton: (props: Record<string, unknown>) => createElement('SheetPrimaryButton', props)
}))
vi.mock('../../../components/sheets/ConfirmModal', () => ({ ConfirmModal: () => null }))
vi.mock('../../../components/list/ListGroup', () => ({
  LIST_LEADING_INSET: 44,
  ListGroup: ({ children }: { children?: ReactNode }) => createElement('ListGroup', null, children),
  ListRow: (props: Record<string, unknown>) => createElement('ListRow', props),
  SectionHeader: (props: Record<string, unknown>) => createElement('SectionHeader', props)
}))
vi.mock('../../../components/icons/OrcaLogo', () => ({ OrcaLogo: 'OrcaLogo' }))
vi.mock('../../../components/icons/MobileAgentIcon', () => ({ MobileAgentIcon: 'MobileAgentIcon' }))
vi.mock('../../../bots/MobileBotTextButton', () => ({ MobileBotTextButton: 'MobileBotTextButton' }))
vi.mock('../../../mobile-web-shell/presentation/DownloadProgressBar', () => ({
  DownloadProgressBar: 'DownloadProgressBar'
}))
vi.mock('../../../settings/settings-screen-frame', () => ({
  SettingsNote: ({ children }: { children?: ReactNode }) =>
    createElement('SettingsNote', null, children),
  SettingsSection: ({ footer, children }: { footer?: ReactNode; children?: ReactNode }) =>
    createElement('SettingsSection', { footer }, children)
}))
vi.mock('../../../platform/clipboard/clipboard', () => ({
  useClipboardWriter: () => ({ writeText: vi.fn() })
}))
vi.mock('../../../platform/haptics/haptics', () => ({
  triggerError: vi.fn(),
  triggerSelection: vi.fn()
}))
vi.mock('../../../transport/connection/client-context', () => ({
  useRpcClientContext: () => ({ getAllClients: () => [], acquire: vi.fn(), release: vi.fn() })
}))
vi.mock('../../../components/host-connection/host-protocol-gates-context', () => ({
  useHostProtocolGates: () => mocks.gates
}))
vi.mock('../../../worktree/execution-hosts/relay-hosts-feed', () => ({
  relayHostsFeed: () => ({ readAll: async () => mocks.relayHosts }),
  useRelayHosts: () => mocks.relayHosts
}))
vi.mock('./use-read-server-updates', () => ({
  environmentIdOf: (host: MobileRelayHost) => host.hostId.slice('runtime:'.length),
  relaysServerUpdates: () => true,
  useReadServerUpdates: vi.fn()
}))
vi.mock('./host-agent-cli-updates', () => ({
  checkHostAgentCliUpdates: vi.fn(),
  forgetDoneHostAgentCliUpdates: vi.fn(),
  runHostAgentCliUpdate: vi.fn(),
  useHostAgentCliUpdates: () => ({ runs: {}, done: {}, updates: [] })
}))
vi.mock('./host-managed-server-update', () => ({
  runManagedServerUpdate: vi.fn(),
  settleManagedServerUpdate: vi.fn(),
  managedServerBehindComputer: () => false,
  useDueManagedServerUpdateKeys: () => '',
  useManagedServerUpdate: () => ({ status: null, run: { phase: 'idle' as const } })
}))
vi.mock('./use-host-orca-update', () => ({
  useHostOrcaUpdate: (key: string) =>
    mocks.orcaByKey.get(key) ?? { snapshot: null, entry: null, impact: null, busy: false },
  useDueHostOrcaUpdateKeys: (keys: readonly string[], isDue: (update: HostOrcaUpdate) => boolean) =>
    keys
      .filter((key) => {
        const update = mocks.orcaByKey.get(key)
        return update ? isDue(update) : false
      })
      .join('\n')
}))
vi.mock('./host-orca-update', () => ({
  discardHostOrcaUpdate: vi.fn(),
  downloadHostOrcaUpdate: vi.fn(),
  prepareHostOrcaUpdateSheet: vi.fn(),
  readHostOrcaUpdate: vi.fn(),
  readHostOrcaUpdateState: (key: string) =>
    mocks.orcaByKey.get(key) ?? { snapshot: null, entry: null, impact: null, busy: false },
  restartHostOrcaUpdate: vi.fn(),
  settleHostOrcaUpdate: vi.fn()
}))

const AUTO_SUPPORT: RemoteServerUpdateSupport = {
  installMode: 'interactive',
  automatic: true,
  reason: 'available'
}

const makeSnapshot = (
  overrides: Partial<RemoteServerUpdaterSnapshot> = {}
): RemoteServerUpdaterSnapshot => ({
  appVersion: '1.4.270',
  runtimeId: 'r1',
  support: AUTO_SUPPORT,
  status: { state: 'not-available' },
  ...overrides
})

const makeCurrentEntry = (
  overrides: Partial<RemoteServerUpdateEntry> = {}
): RemoteServerUpdateEntry => ({
  environmentId: 'srv-1',
  name: 'Linux box',
  phase: 'current',
  currentVersion: '1.4.270',
  targetVersion: '1.4.270',
  progress: null,
  runtimeId: 'r1',
  liveTabCount: 0,
  liveLeafCount: 0,
  support: AUTO_SUPPORT,
  error: null,
  ...overrides
})

const setOrca = (
  key: string,
  snapshot: Partial<RemoteServerUpdaterSnapshot>,
  entry: RemoteServerUpdateEntry | null = null
) => {
  mocks.orcaByKey.set(key, {
    snapshot: makeSnapshot(snapshot),
    entry,
    impact: null,
    busy: false
  })
}

const stubClient: RpcClient = {
  sendRequest: async () => ({ id: 'req', ok: true as const, result: {} }),
  subscribe: () => () => {},
  getState: () => 'connected',
  getReconnectAttempt: () => 0,
  getLastConnectedAt: () => 0,
  updateTerminalSubscriptionViewport: () => {},
  onStateChange: () => () => {},
  notifyForeground: () => {},
  close: () => {}
}

let tree: ReactTestRenderer | null = null

const render = (element: ReactElement): ReactTestRenderer => {
  if (tree) {
    act(() => tree?.unmount())
  }
  act(() => {
    tree = create(element)
  })
  return tree!
}

const findHost = (rendered: ReactTestRenderer, typeName: string): ReactTestInstance =>
  rendered.root.find((node) => node.type === typeName)

beforeEach(() => {
  mocks.orcaByKey.clear()
  mocks.relayHosts = []
  mocks.gates.desktopAppVersion = '1.4.270'
  mocks.gates.hostCapabilities = [
    REMOTE_SERVER_UPDATE_CAPABILITY,
    REMOTE_SERVER_UPDATE_MOBILE_CAPABILITY
  ]
  mocks.gates.hostUpdateSupport = undefined
})

afterEach(() => {
  if (tree) {
    act(() => tree?.unmount())
  }
  tree = null
})

describe('HostOrcaUpdateSheet current-phase version skew', () => {
  const renderSheet = (options: {
    currentVersion: string
    entryClientVersion?: string
    clientVersion?: string
    clientName?: string
  }) =>
    findHost(
      render(
        createElement(HostOrcaUpdateSheet, {
          visible: true,
          hostName: 'Linux box',
          update: {
            snapshot: makeSnapshot({ appVersion: options.currentVersion }),
            entry: makeCurrentEntry({
              currentVersion: options.currentVersion,
              ...(options.entryClientVersion ? { clientVersion: options.entryClientVersion } : {})
            }),
            impact: null,
            busy: false
          },
          online: true,
          ...(options.clientVersion ? { clientVersion: options.clientVersion } : {}),
          ...(options.clientName ? { clientName: options.clientName } : {}),
          onClose: vi.fn(),
          onDownload: vi.fn(),
          onRestart: vi.fn()
        })
      ),
      'MobileStateView'
    )

  it('labels a behind remote host as older than the paired computer instead of up to date', () => {
    const stateView = renderSheet({
      currentVersion: '1.4.270',
      clientVersion: '1.4.290',
      clientName: 'MacBook'
    })
    expect(stateView.props.icon).toBe('Info')
    expect(stateView.props.title).toBe('Older than MacBook')
    expect(stateView.props.message).toBe('1.4.270')
  })

  it('falls back to "Older than this app" when entry.clientVersion is newer without clientName', () => {
    const stateView = renderSheet({ currentVersion: '1.4.270', entryClientVersion: '1.4.290' })
    expect(stateView.props.icon).toBe('Info')
    expect(stateView.props.title).toBe('Older than this app')
  })

  it('keeps "Orca is up to date" when the host matches or exceeds clientVersion', () => {
    const stateView = renderSheet({
      currentVersion: '1.4.290',
      clientVersion: '1.4.290',
      clientName: 'MacBook'
    })
    expect(stateView.props.icon).toBe('CircleCheck')
    expect(stateView.props.title).toBe('Orca is up to date')
  })
})

describe('HostUpdatesSection resting status parity', () => {
  const footerFor = (snapshot: Partial<RemoteServerUpdaterSnapshot>, openUpdate?: boolean) => {
    setOrca('host-1', snapshot)
    return findHost(
      render(
        createElement(HostUpdatesSection, {
          hostId: 'host-1',
          hostName: 'Linux desktop',
          client: stubClient,
          online: true,
          showToast: vi.fn(),
          openUpdate
        })
      ),
      'SettingsSection'
    ).props.footer
  }

  it('omits "Up to date" when a manual/non-automatic interactive host reports not-available', () => {
    expect(
      footerFor({
        support: {
          installMode: 'interactive',
          automatic: false,
          reason: 'manual-service-update-required'
        }
      })
    ).toBeUndefined()
  })

  it('shows manual steps instead of "Up to date" when snapshot support is non-automatic headless', () => {
    expect(
      footerFor({
        support: {
          installMode: 'unsupported-headless-serve',
          automatic: false,
          reason: 'manual-service-update-required'
        }
      })
    ).toBe('Update it with its package manager or service manager.')
  })

  it('omits "Up to date" when not-available carries a policy-delayed update', () => {
    expect(
      footerFor({
        status: {
          state: 'not-available',
          delayedUpdate: {
            version: '1.4.290',
            releasedAt: '2026-12-10T00:00:00Z',
            availableAt: '2026-12-17T00:00:00Z',
            delayDays: 7
          }
        }
      })
    ).toBeUndefined()
  })

  it('shows desktop update steps instead of "Up to date" when opened from a needs-newer-Orca notice', () => {
    expect(footerFor({}, true)).toBe('On the computer, open Orca and check for updates.')
  })

  it('keeps "Up to date" for a healthy automatic host at not-available on normal visit', () => {
    expect(footerFor({})).toBe('Up to date')
  })
})

describe('useHostServerUpdates relayed server row and sheet parity', () => {
  function Harness(props: { computerVersion: string | null }) {
    const servers = useHostServerUpdates({
      hostId: 'mac-1',
      client: stubClient,
      online: true,
      hostCapabilities: [
        REMOTE_SERVER_UPDATE_CAPABILITY,
        REMOTE_SERVER_UPDATE_MOBILE_CAPABILITY,
        MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY
      ],
      computerVersion: props.computerVersion,
      computerOffer: null,
      computerName: 'MacBook',
      showToast: vi.fn()
    })
    return createElement('View', null, servers.rows, servers.sheet)
  }

  const relayHost: MobileRelayHost = {
    hostId: 'runtime:srv-1',
    label: 'Linux server',
    health: 'available',
    relay: 'ready'
  }

  it('labels a behind relayed server row as older than the paired computer without a check icon', () => {
    mocks.relayHosts = [relayHost]
    setOrca('mac-1\u0000runtime:srv-1', { appVersion: '1.4.270' }, makeCurrentEntry())
    const row = findHost(render(createElement(Harness, { computerVersion: '1.4.290' })), 'ListRow')
    expect(row.props.subtitle).toBe('1.4.270')
    expect(row.props.subtitleNote?.text).toBe('Older than MacBook')
    expect(row.props.accessory).toBeUndefined()
  })

  it('passes computerVersion and computerName to HostOrcaUpdateSheet for relayed servers', () => {
    mocks.relayHosts = [relayHost]
    setOrca('mac-1\u0000runtime:srv-1', {
      appVersion: '1.4.270',
      status: { state: 'available', version: '1.4.280', changelog: null }
    })
    const sheet = render(createElement(Harness, { computerVersion: '1.4.290' })).root.findByType(
      HostOrcaUpdateSheet
    )
    expect(sheet.props.clientVersion).toBe('1.4.290')
    expect(sheet.props.clientName).toBe('MacBook')
  })

  it('keeps "Updated to" with a check icon when the relayed server matches the paired computer', () => {
    mocks.relayHosts = [relayHost]
    setOrca(
      'mac-1\u0000runtime:srv-1',
      { appVersion: '1.4.290' },
      makeCurrentEntry({ currentVersion: '1.4.290' })
    )
    const row = findHost(render(createElement(Harness, { computerVersion: '1.4.290' })), 'ListRow')
    expect(row.props.subtitle).toBe('Updated to 1.4.290')
    expect(row.props.accessory).toBeDefined()
  })
})
