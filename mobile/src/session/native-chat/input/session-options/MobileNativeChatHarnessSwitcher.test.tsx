// @vitest-environment happy-dom
import { act, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionOptionDescriptor } from '../../../../../../src/shared/native-chat/input/native-chat-session-options'
import type { MobileStructuredHarnessSwitch } from '../../agent-session/mobile-structured-agent-session-contract'
import type { MobileNativeChatOfflineQueue as OfflineQueue } from '../../composer/delivery/use-mobile-native-chat-offline-sends'
import { MobileNativeChatOfflineQueue } from '../queued-messages/MobileNativeChatOfflineQueue'
import { MobileNativeChatNoticeContext } from '../../transcript/notices/mobile-native-chat-notice-context'
import { MobileNativeChatNoticeRow } from '../../transcript/notices/MobileNativeChatNoticeRow'
import {
  MobileNativeChatSessionOptionPickers,
  type MobileNativeChatPickerPresentation
} from './MobileNativeChatSessionOptionPickers'
import {
  buildTargetSessionOptions,
  buildTargetSwitchPatch,
  type MobileHarnessSwitchPickerData
} from './use-mobile-harness-switch-picker'
import type { MobileNativeChatSessionOptionsController } from './use-mobile-native-chat-session-options'

vi.mock('react-native', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('react-native-web')),
  Keyboard: { dismiss: vi.fn() },
  AccessibilityInfo: { announceForAccessibilityWithOptions: vi.fn() }
}))
vi.mock('react-native-svg', () => ({
  default: 'svg',
  Svg: 'svg',
  Path: 'path',
  Circle: 'circle',
  Line: 'line',
  Rect: 'rect',
  Polyline: 'polyline',
  Polygon: 'polygon',
  Defs: 'defs',
  G: 'g',
  LinearGradient: 'linearGradient',
  Stop: 'stop'
}))
vi.mock('react-native-gesture-handler', () => ({
  GestureHandlerRootView: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  GestureDetector: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Gesture: { Pan: () => ({}) }
}))
vi.mock('react-native-reanimated', () => ({
  default: { View: 'div' },
  Easing: { bezier: () => (t: number) => t, linear: (t: number) => t },
  cubicBezier: () => (t: number) => t,
  useSharedValue: (v: unknown) => ({ value: v }),
  useAnimatedStyle: () => ({}),
  withTiming: (v: unknown) => v,
  withSpring: (v: unknown) => v
}))
vi.mock('../../../../platform/haptics/haptics', () => ({
  triggerSelection: vi.fn(),
  triggerMediumImpact: vi.fn(),
  triggerLightImpact: vi.fn(),
  triggerError: vi.fn()
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null }
}))
vi.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US' }] }))
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0,
  getItemAsync: async () => null,
  setItemAsync: async () => {}
}))
vi.mock('expo-router', () => ({
  useRouter: () => ({ push: vi.fn() }),
  useLocalSearchParams: () => ({})
}))
vi.mock('expo-linking', () => ({ openURL: vi.fn() }))
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn() }))
vi.mock('react-native-webview', () => ({ WebView: () => null }))
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 })
}))
vi.mock('../../transcript/bot-cards/mobile-native-chat-bot-cards', () => ({
  mobileNativeChatBotCard: () => null
}))
vi.mock('../../transcript/notices/MobileNativeChatUsageLimitStatus', () => ({
  MobileNativeChatUsageLimitRow: () => null
}))
vi.mock('../../../../host-update-notice/HostUpdateNotice', () => ({ HostUpdateNotice: () => null }))
vi.mock('../../transcript/message-content/MobileNativeChatMarkdown', () => ({
  MobileNativeChatMarkdown: () => null
}))
vi.mock('../../transcript/notices/MobileNativeChatGoalCheckNotice', () => ({
  MobileNativeChatGoalCheckNotice: () => null
}))
vi.mock('../../transcript/notices/MobileAntigravityVerificationAction', () => ({
  MobileAntigravityVerificationAction: () => null
}))
vi.mock('../../../../components/bottom-drawer/BottomDrawer', () => ({
  BottomDrawer: ({ visible, children }: { visible: boolean; children: React.ReactNode }) =>
    visible ? <div data-testid="bottom-drawer">{children}</div> : null
}))
vi.mock('../../../../components/icons/MobileAgentIcon', () => ({
  MobileAgentIcon: ({ agentId }: { agentId: string }) => <span data-agent-icon={agentId} />
}))
vi.mock('../../../../components/reorder/DragReorderList', () => ({ DragReorderList: () => null }))
vi.mock('../../../../components/sheets/ActionSheetModal', () => ({ ActionSheetModal: () => null }))
vi.mock('../queued-messages/MobileQueuedMessageComposer', () => ({
  MobileQueuedMessageComposer: () => null
}))
vi.mock('../queued-messages/MobileQueuedMessageScrollList', () => ({
  MobileQueuedMessageScrollList: ({
    children
  }: {
    children: React.ReactNode | ((props: Record<string, unknown>) => React.ReactNode)
  }) => <div>{typeof children === 'function' ? children({}) : children}</div>
}))
vi.mock('../../../../theme/use-large-system-text', () => ({ useLargeSystemText: () => false }))

const STUDIO_MAC_NOTICE = { hostName: 'Studio Mac' }

function mount(element: React.ReactElement) {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  act(() => root.render(element))
  return {
    container,
    rerender: (next: React.ReactElement) => act(() => root.render(next)),
    unmount: () => {
      act(() => root.unmount())
      container.remove()
    }
  }
}

const makeController = (
  overrides: Partial<MobileNativeChatSessionOptionsController> = {}
): MobileNativeChatSessionOptionsController => ({
  snapshot: [
    {
      id: 'model',
      label: 'Model',
      category: 'model',
      kind: {
        type: 'select',
        currentValue: 'gpt-5.4',
        choices: [{ value: 'gpt-5.4', label: 'GPT-5.4' }]
      },
      valueSource: 'reported',
      transport: 'agent-session',
      settable: true
    }
  ],
  pendingId: null,
  setOption: vi.fn(async () => true),
  invokeAction: vi.fn(async () => true),
  recordCommand: vi.fn(),
  ...overrides
})

const makeHarnessSwitch = (
  overrides: Partial<MobileStructuredHarnessSwitch> = {}
): MobileStructuredHarnessSwitch => ({
  activeAgent: 'codex',
  pendingSwitch: null,
  queuedSwitchAgent: null,
  selectedAgent: 'codex',
  switching: false,
  unavailableReason: null,
  switchTo: vi.fn(async () => true),
  cancelSwitch: vi.fn(async () => true),
  ...overrides
})

const makePickerData = (
  overrides: Partial<MobileHarnessSwitchPickerData> = {}
): MobileHarnessSwitchPickerData => ({
  agents: [
    { agent: 'codex', label: 'Codex' },
    { agent: 'claude', label: 'Claude' }
  ],
  inventoryFailed: false,
  retryInventory: vi.fn(),
  targetDescriptors: [],
  setTargetOption: vi.fn(async () => true),
  ...overrides
})

function PickerHarness({
  controller,
  harnessSwitch,
  pickerData,
  initialPage = null,
  hostName = 'MacBook Pro'
}: {
  controller: MobileNativeChatSessionOptionsController
  harnessSwitch?: MobileStructuredHarnessSwitch | null
  pickerData?: MobileHarnessSwitchPickerData | null
  initialPage?: string | null
  hostName?: string
}) {
  const [presentation, setPresentation] = useState<MobileNativeChatPickerPresentation | null>(
    initialPage ? { page: initialPage, refocus: false } : null
  )
  const noticeContext = useMemo(() => ({ hostName }), [hostName])
  return (
    <MobileNativeChatNoticeContext.Provider value={noticeContext}>
      <MobileNativeChatSessionOptionPickers
        controller={controller}
        isWorking={false}
        title="Codex"
        harnessSwitch={harnessSwitch}
        harnessSwitchPicker={pickerData}
        presentation={presentation}
        onNavigate={(page) => setPresentation(page ? { page, refocus: false } : null)}
        onDrawerOpen={(page) => setPresentation({ page, refocus: false })}
      />
    </MobileNativeChatNoticeContext.Provider>
  )
}

function clickButton(container: Element, predicate: (el: Element) => boolean) {
  const target = [...container.querySelectorAll('[role="button"], [role="radio"]')].find(predicate)
  expect(target).toBeTruthy()
  act(() => {
    target!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

describe('MobileNativeChatSessionOptionPickers harness switcher', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    vi.clearAllMocks()
  })

  it('opens for Agent even with no live writable model rows, picks an agent, and cancels on active agent tap', () => {
    const switchTo = vi.fn(async () => true)
    const cancelSwitch = vi.fn(async () => true)
    const controller = makeController({ snapshot: [] })
    const mounted = mount(
      <PickerHarness
        controller={controller}
        harnessSwitch={makeHarnessSwitch({ switchTo, cancelSwitch })}
        pickerData={makePickerData()}
      />
    )
    clickButton(mounted.container, (el) => el.getAttribute('aria-label') === 'Agent, Codex')
    const drawer = mounted.container.querySelector('[data-testid="bottom-drawer"]')!
    expect(drawer.textContent).toContain('Codex')
    expect(drawer.textContent).toContain('Done')

    clickButton(drawer, (el) => el.getAttribute('aria-label') === 'Agent, Codex')
    expect(drawer.querySelector('[aria-label="Back"]')).toBeTruthy()
    expect(drawer.querySelector('[aria-label="Done"]')).toBeNull()
    expect(drawer.textContent).not.toContain('Current')

    clickButton(drawer, (el) => el.textContent?.includes('Claude') === true)
    expect(switchTo).toHaveBeenCalledWith('claude')
    expect(drawer.querySelector('[aria-label="Done"]')).toBeTruthy()

    mounted.rerender(
      <PickerHarness
        controller={controller}
        harnessSwitch={makeHarnessSwitch({
          pendingSwitch: { agent: 'claude' },
          selectedAgent: 'claude',
          switchTo,
          cancelSwitch
        })}
        pickerData={makePickerData()}
      />
    )
    clickButton(drawer, (el) => el.getAttribute('aria-label') === 'Agent, Claude')
    expect(drawer.textContent).toContain('Current')
    clickButton(drawer, (el) => el.textContent?.includes('Codex') === true)
    expect(cancelSwitch).toHaveBeenCalledTimes(1)
    mounted.unmount()
  })

  it('shows pending switch footer with Cancel vs queued switch footer without Cancel', () => {
    const cancelSwitch = vi.fn(async () => true)
    const controller = makeController()
    const mounted = mount(
      <PickerHarness
        controller={controller}
        harnessSwitch={makeHarnessSwitch({
          pendingSwitch: { agent: 'claude' },
          selectedAgent: 'claude',
          cancelSwitch
        })}
        pickerData={makePickerData()}
        initialPage={'\u0000options'}
      />
    )
    expect(mounted.container.textContent).toContain('Switches to Claude for your next message')
    clickButton(mounted.container, (el) => el.getAttribute('aria-label') === 'Cancel')
    expect(cancelSwitch).toHaveBeenCalledTimes(1)

    mounted.rerender(
      <PickerHarness
        controller={controller}
        harnessSwitch={makeHarnessSwitch({
          pendingSwitch: null,
          queuedSwitchAgent: 'claude',
          selectedAgent: 'codex'
        })}
        pickerData={makePickerData()}
        initialPage={'\u0000options'}
      />
    )
    expect(mounted.container.textContent).toContain('Queued message switches to Claude')
    expect(mounted.container.querySelector('[aria-label="Cancel"]')).toBeNull()
    mounted.unmount()
  })

  it('routes staged target model and effort edits to setTargetOption instead of live controller.setOption', () => {
    const setOption = vi.fn(async () => true)
    const setTargetOption = vi.fn(async () => true)
    const targetDescriptors: SessionOptionDescriptor[] = [
      {
        id: 'model',
        label: 'Model',
        category: 'model',
        kind: {
          type: 'select',
          currentValue: 'claude-opus-4-7',
          choices: [
            { value: 'claude-opus-4-7', label: 'Opus 4.7' },
            { value: 'claude-sonnet-4-6', label: 'Sonnet 4.6' }
          ]
        },
        valueSource: 'default',
        transport: 'agent-session',
        settable: true
      }
    ]
    const mounted = mount(
      <PickerHarness
        controller={makeController({ setOption })}
        harnessSwitch={makeHarnessSwitch({
          pendingSwitch: { agent: 'claude' },
          selectedAgent: 'claude'
        })}
        pickerData={makePickerData({
          targetDescriptors,
          targetModelLabel: 'Opus 4.7',
          setTargetOption
        })}
        initialPage={'\u0000options'}
      />
    )
    const pill = mounted.container.querySelector(
      '[aria-label="Switches to Claude for your next message, Opus 4.7"]'
    )
    expect(pill?.querySelector('[data-agent-icon="claude"]')).toBeTruthy()
    expect(pill?.textContent).toContain('Opus 4.7')
    expect(pill?.textContent).not.toContain('Claude · Opus 4.7')

    const drawer = mounted.container.querySelector('[data-testid="bottom-drawer"]')!
    clickButton(drawer, (el) => el.getAttribute('aria-label')?.startsWith('Model,') === true)
    clickButton(drawer, (el) => el.textContent?.includes('Sonnet 4.6') === true)
    expect(setTargetOption).toHaveBeenCalledWith('model', 'claude-sonnet-4-6')
    expect(setOption).not.toHaveBeenCalled()
    mounted.unmount()
  })

  it('falls back to staged agent name on the composer pill when no target model is known yet', () => {
    const mounted = mount(
      <PickerHarness
        controller={makeController()}
        harnessSwitch={makeHarnessSwitch({
          pendingSwitch: { agent: 'claude' },
          selectedAgent: 'claude'
        })}
        pickerData={makePickerData({ targetDescriptors: [] })}
      />
    )
    const pill = mounted.container.querySelector(
      '[aria-label="Switches to Claude for your next message"]'
    )
    expect(pill?.querySelector('[data-agent-icon="claude"]')).toBeTruthy()
    expect(pill?.textContent).toContain('Claude')
    mounted.unmount()
  })

  it('shows unavailable lock captions, dims non-active agents, and shows Retry on inventory failure', () => {
    const retryInventory = vi.fn()
    const mounted = mount(
      <PickerHarness
        controller={makeController()}
        harnessSwitch={makeHarnessSwitch({ unavailableReason: 'host-outdated' })}
        pickerData={makePickerData()}
        initialPage={'\u0000agent'}
        hostName="Studio Mac"
      />
    )
    expect(mounted.container.textContent).toContain('Switching needs a newer version on Studio Mac')
    const drawer = mounted.container.querySelector('[data-testid="bottom-drawer"]')!
    const rows = [...drawer.querySelectorAll('[role="button"], [role="radio"]')]
    expect(
      rows.find((el) => el.textContent?.includes('Claude'))?.getAttribute('aria-disabled')
    ).toBe('true')
    expect(
      rows.find((el) => el.textContent?.includes('Codex'))?.getAttribute('aria-disabled')
    ).not.toBe('true')

    mounted.rerender(
      <PickerHarness
        controller={makeController()}
        harnessSwitch={makeHarnessSwitch({ unavailableReason: 'host-unsupported' })}
        pickerData={makePickerData()}
        initialPage={'\u0000agent'}
        hostName="Studio Mac"
      />
    )
    expect(mounted.container.textContent).toContain("Studio Mac can't switch agents yet")

    mounted.rerender(
      <PickerHarness
        controller={makeController()}
        harnessSwitch={makeHarnessSwitch({ unavailableReason: 'host-unreachable' })}
        pickerData={makePickerData()}
        initialPage={'\u0000agent'}
        hostName="Studio Mac"
      />
    )
    expect(mounted.container.textContent).toContain("Can't reach Studio Mac")

    mounted.rerender(
      <PickerHarness
        controller={makeController()}
        harnessSwitch={makeHarnessSwitch()}
        pickerData={makePickerData({ inventoryFailed: true, retryInventory })}
        initialPage={'\u0000agent'}
      />
    )
    expect(mounted.container.textContent).toContain("Couldn't load agents")
    clickButton(mounted.container, (el) => el.getAttribute('aria-label') === 'Retry')
    expect(retryInventory).toHaveBeenCalledTimes(1)
    mounted.unmount()
  })

  it('builds target options and switch patches from the target catalog without copying source options', () => {
    const host = {
      catalog: {
        origin: 'probe' as const,
        fetchedAt: 1,
        models: [
          {
            id: 'claude-opus-4-7',
            label: 'Opus 4.7',
            isDefault: true,
            efforts: [
              { value: 'medium', label: 'Medium' },
              { value: 'high', label: 'High' }
            ],
            defaultEffort: 'medium',
            supportsFastMode: true
          }
        ]
      },
      seed: { model: 'claude-opus-4-7', effort: 'high' }
    }
    const built = buildTargetSessionOptions({
      pendingSwitch: { agent: 'claude' },
      host,
      disabled: false
    })
    expect(built.modelLabel).toBe('Opus 4.7')
    expect(built.descriptors.map((d) => d.id)).toEqual(expect.arrayContaining(['model', 'effort']))
    expect(
      buildTargetSwitchPatch({
        harnessSwitch: makeHarnessSwitch({
          pendingSwitch: { agent: 'claude' },
          pickedTargetSelection: { agent: 'claude' }
        }),
        host,
        descriptorId: 'effort',
        value: 'high'
      })
    ).toEqual({ agent: 'claude', options: { effort: 'high' }, modelLabel: 'Opus 4.7' })
  })

  it('renders Switches to caption on offline queued cards and localized harness-switched dividers', () => {
    const queue: OfflineQueue = {
      sends: [
        {
          id: 'offline-1',
          seq: 1,
          text: 'Continue with Claude',
          images: [],
          files: [],
          skills: [],
          skillOrigin: null,
          targetSelection: { agent: 'claude' }
        }
      ],
      ready: false,
      lockReason: 'disconnected',
      composerHidden: false,
      composerLock: { disabled: false, offline: true },
      send: vi.fn(async () => true),
      sendNow: vi.fn(async () => true),
      remove: vi.fn(async () => true),
      edit: vi.fn(async () => true),
      resume: vi.fn(async () => true)
    }
    const offline = mount(
      <MobileNativeChatNoticeContext.Provider value={STUDIO_MAC_NOTICE}>
        <MobileNativeChatOfflineQueue queue={queue} agent="codex" />
      </MobileNativeChatNoticeContext.Provider>
    )
    expect(offline.container.textContent).toContain('Switches to Claude')
    offline.unmount()

    const divider = mount(
      <MobileNativeChatNoticeRow
        blocks={[
          {
            type: 'text',
            tone: 'notice',
            text: 'Switched',
            presentation: 'harness-switched',
            harnessSwitch: { fromAgent: 'codex', toAgent: 'claude' }
          }
        ]}
        fontScale={1}
      />
    )
    expect(divider.container.textContent).toContain('Switched from Codex to Claude')
    divider.unmount()
  })
})
