import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTestBotItem } from '../../../../src/shared/bots/bot-item.test-fixture'
import { BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import { AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY } from '../../../../src/shared/agent-session/requests/agent-session-current-requests-capability'
import { createAgentSessionCurrentRequestsReader } from '../../../../src/shared/agent-session/requests/agent-session-current-requests-reader'
import { AGENT_SESSION_STATUS_FEED_RUNTIME_CAPABILITY } from '../../../../src/shared/agent-session/view/agent-session-attention-capabilities'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { HostStatusGatesContext } from '../../components/host-connection/host-protocol-gates-context'
import type { HostStatusGates } from '../../transport/connection/host-status-gates'
import { RpcRefusedError } from '../../transport/rpc/rpc-refused-error'
import type { MobileWorkerApproval } from '../../session/native-chat/input/prompts/use-mobile-worker-approvals'
import type { StructuredApprovalItem } from '../../session/native-chat/input/prompts/mobile-structured-agent-prompts'

vi.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  Pressable: 'Pressable',
  AccessibilityInfo: {
    announceForAccessibility: () => {},
    isReduceMotionEnabled: () => Promise.resolve(false),
    addEventListener: () => ({ remove: () => {} })
  },
  AppState: { addEventListener: () => ({ remove: () => {} }) },
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  StyleSheet: { create: (x: unknown) => x, hairlineWidth: 1 },
  useColorScheme: () => 'light',
  Appearance: { getColorScheme: () => 'light', addChangeListener: () => ({ remove: () => {} }) }
}))
vi.mock('react-native-css/components/ActivityIndicator', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { ActivityIndicator: reactNative.ActivityIndicator ?? 'ActivityIndicator' }
})
vi.mock('react-native-css/components/Image', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { Image: reactNative.Image ?? 'Image' }
})
vi.mock('react-native-css/components/KeyboardAvoidingView', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { KeyboardAvoidingView: reactNative.KeyboardAvoidingView ?? 'KeyboardAvoidingView' }
})
vi.mock('react-native-css/components/Pressable', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { Pressable: reactNative.Pressable ?? 'Pressable' }
})
vi.mock('react-native-css/components/ScrollView', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { ScrollView: reactNative.ScrollView ?? 'ScrollView' }
})
vi.mock('react-native-css/components/Text', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { Text: reactNative.Text ?? 'Text' }
})
vi.mock('react-native-css/components/TextInput', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { TextInput: reactNative.TextInput ?? 'TextInput' }
})
vi.mock('react-native-css/components/View', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { View: reactNative.View ?? 'View' }
})
vi.mock('react-native-css', () => ({ styled: (component: unknown) => component }))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string, values?: Record<string, unknown>) =>
    values
      ? Object.entries(values).reduce(
          (acc, [k, v]) => acc.replaceAll(`{{${k}}}`, String(v)),
          fallback
        )
      : fallback
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
vi.mock('../../session/native-chat/input/prompts/MobileNativeChatAsk', () => ({
  MobileNativeChatAsk: 'MobileNativeChatAsk'
}))
vi.mock('../../components/motion/page-motion', () => ({
  useMotionState: () => ({ ref: null, style: {} })
}))
vi.mock('../../components/motion/css-transition', () => ({
  MotionView: 'View',
  cssTransition: () => ({})
}))
vi.mock('../../components/list/ListGroup', () => ({
  LIST_LEADING_INSET: 44,
  LIST_ROW_PADDING: 12
}))
vi.mock('../../host-update-notice/HostUpdateNotice', () => ({
  useHostUpdateToast: () => () => {}
}))
vi.mock('../../platform/haptics/haptics', () => ({
  triggerError: () => {}
}))
vi.mock('../../components/nav-bar/FilterChip', () => ({
  FilterChip: ({ label, onPress }: { label: string; onPress: () => void }) =>
    createElement('Chip', { label, onPress })
}))

const { useTransientToast } = await import('../../components/feedback/TransientToast')
const { ItemAskAnswers, resolveChatAsk } = await import('./MobileBotNeedsYouAnswers')
const { NeedsYouApprovalContext, NeedsYouChips } = await import('./MobileBotNeedsYouChips')
const { WorkerApprovalAnswers } = await import('./MobileBotWorkerApprovalAnswers')
const { publishWorkerApprovalStream, unpublishWorkerApprovalStream } =
  await import('./worker-approval-stream-store')
const { readWaitingChatRequest, useWaitingChatRequest } =
  await import('./waiting-chat-current-request')

const renderers: ReactTestRenderer[] = []
afterEach(() => {
  while (renderers.length > 0) {
    const r = renderers.pop()!
    act(() => r.unmount())
  }
  vi.useRealTimers()
})

const translate = (_key: string, fallback: string) => fallback

function gatesWith(hostCapabilities: string[]): HostStatusGates {
  return {
    hostCapabilities,
    floatingWorkspaceEnabled: false,
    desktopAppVersion: null,
    compatVerdict: { kind: 'ok' },
    hostProtocolWindow: { protocolVersion: undefined, minCompatibleMobileVersion: undefined },
    statusPending: false,
    statusReadable: true
  }
}

function approvalItem(
  overrides: Partial<StructuredApprovalItem['body']> = {}
): StructuredApprovalItem {
  return {
    itemId: 'apr-1',
    sequence: 1,
    revision: 1,
    observedAt: 100,
    body: {
      kind: 'approval',
      title: 'Allow Bash?',
      toolName: 'Bash',
      detail: JSON.stringify({ command: 'rm -rf /tmp/demo', dangerouslyDisableSandbox: true }),
      options: [
        { id: 'allow', label: 'Allow', intent: 'allow_once' },
        { id: 'deny', label: 'Deny', intent: 'reject_once' }
      ],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null },
      ...overrides
    }
  }
}

describe('inline approval consent and hardening', () => {
  it('STA-21752: never offers inline approval chips for plan approvals without plan content', () => {
    const plan = approvalItem({
      title: 'Review proposed plan',
      subject: { kind: 'plan', text: '# Full plan\n1. Drop table' }
    })
    expect(resolveChatAsk({ fence: 1, prompt: plan }, translate)).toBeNull()

    const shell = approvalItem()
    const resolved = resolveChatAsk({ fence: 1, prompt: shell }, translate)
    expect(resolved?.kind).toBe('approval')
    if (resolved?.kind === 'approval') {
      expect(resolved.line).toBe('Allow Bash?')
      expect(resolved.permission.detail).toContain('rm -rf /tmp/demo')
    }
  })

  it('STA-21752: clears stale waiting chat prompt immediately when status changes while replacement loads', async () => {
    const client = createFakeRpcClient()
    const observed: { current: ReturnType<typeof useWaitingChatRequest> } = { current: null }
    function Harness() {
      observed.current = useWaitingChatRequest(client, 's-stale')
      return null
    }
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(
        createElement(
          HostStatusGatesContext.Provider,
          {
            value: gatesWith([
              AGENT_SESSION_STATUS_FEED_RUNTIME_CAPABILITY,
              AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY
            ])
          },
          createElement(Harness)
        )
      )
    })
    renderers.push(renderer)
    // Emit initial status frame -> resolves prompt 1.
    const statusSub = client.streams.find((sub) => sub.method === 'agentSession.subscribeStatus')
    expect(statusSub).toBeDefined()
    await act(async () => {
      statusSub!.emit({
        type: 'snapshot',
        sessions: [
          {
            sessionId: 's-stale',
            status: 'attention',
            statusStartedAt: 100,
            awaitsApproval: { tool: 'Read', input: 'a.ts' }
          }
        ]
      })
    })
    const histReq = client.requests.findLast((r) => r.method === 'agentSession.history')!
    await act(async () => {
      histReq.resolve({ id: '1', ok: true, result: { ok: true, page: { fence: 1, items: [] } } })
    })
    await act(async () => {
      await Promise.resolve()
    })
    const curReq = client.requests.findLast((r) => r.method === 'agentSession.currentRequests')!
    const reqParams = curReq.args[1]
    const reqVersion =
      typeof reqParams === 'object' &&
      reqParams !== null &&
      'version' in reqParams &&
      typeof reqParams.version === 'string'
        ? reqParams.version
        : ''
    await act(async () => {
      curReq.resolve({
        id: '2',
        ok: true,
        result: {
          restart: false,
          marker: {
            contract: AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY,
            sessionId: 's-stale',
            epoch: '',
            publisher: '',
            revision: 0,
            owner: '',
            version: reqVersion
          },
          json: JSON.stringify([approvalItem({ title: 'Allow Read?', toolName: 'Read' })]),
          nextCursor: null
        }
      })
    })
    expect(observed.current?.prompt?.body.kind).toBe('approval')
    // Status changes to a new approval; prior prompt MUST clear synchronously while replacement loads.
    await act(async () => {
      statusSub!.emit({
        type: 'snapshot',
        sessions: [
          {
            sessionId: 's-stale',
            status: 'attention',
            statusStartedAt: 200,
            awaitsApproval: { tool: 'Bash', input: 'rm -rf /tmp/demo' }
          }
        ]
      })
    })
    expect(observed.current).toBeNull()
  })

  it('STA-21752: binds worker approval summary, reason, command and sandbox opt-out to inline Allow/Deny chips', () => {
    const pub = Symbol('worker-consent')
    const entry: MobileWorkerApproval = {
      at: '2026-12-02T00:00:00Z',
      worker: {
        label: 'Deployer',
        partyKey: 'dispatch:d1',
        role: 'worker',
        agentKind: 'claude',
        status: 'running'
      },
      approval: {
        v: 1,
        approvalId: 'apr-w1',
        state: 'open',
        worker: { handle: 'w1', dispatchId: 'd1', taskId: 't1' },
        summary: {
          title: 'Allow Bash?',
          tool: 'Bash',
          detail: JSON.stringify({ command: 'rm -rf build', dangerouslyDisableSandbox: true }),
          reason: 'Needs shell outside sandbox'
        },
        allowedActions: ['allow', 'deny']
      }
    }
    publishWorkerApprovalStream('coord-consent', pub, { open: [entry], answer: async () => null })
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        createElement(WorkerApprovalAnswers, {
          worker: {
            key: 'w1',
            title: 'Generic worker title',
            state: 'needs-you',
            dispatchId: 'd1',
            startedAt: 100
          },
          coordinatorSessionId: 'coord-consent',
          title: 'Generic worker title',
          disabled: false,
          answer: () => {}
        })
      )
    })
    renderers.push(renderer)
    const rendered = JSON.stringify(renderer.toJSON())
    expect(rendered).toContain('Allow Bash for Deployer?')
    expect(rendered).toContain('Needs shell outside sandbox')
    expect(rendered).toContain('rm -rf build')
    expect(rendered).toContain('dangerouslyDisableSandbox')
    expect(rendered).toContain('Allow')
    expect(rendered).toContain('Deny')
    unpublishWorkerApprovalStream('coord-consent', pub)
  })

  it('STA-21752: shows blockedPath while collapsed even when it only appears in hidden shell otherArguments', () => {
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        createElement(NeedsYouApprovalContext, {
          consent: {
            toolName: 'Bash',
            blockedPath: '/etc/secret.conf',
            detail: JSON.stringify({ command: 'cat file', cwd: '/etc/secret.conf' })
          }
        })
      )
    })
    renderers.push(renderer)
    const rendered = JSON.stringify(renderer.toJSON())
    expect(rendered).toContain('Needs access to: ')
    expect(rendered).toContain('/etc/secret.conf')
  })

  it('STA-21774: unrelated plain error toast queues behind active Undo action toast', () => {
    vi.useFakeTimers()
    let api!: ReturnType<typeof useTransientToast>
    function Harness() {
      api = useTransientToast()
      return null
    }
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(createElement(Harness))
    })
    renderers.push(renderer)
    const undo = vi.fn()
    act(() => {
      api.showToast({ message: 'Sent "Allow"', action: { label: 'Undo', onPress: undo } })
    })
    act(() => {
      api.showToast('Unrelated error')
    })
    expect(api.message).toBe('Sent "Allow"')
    expect(api.action?.label).toBe('Undo')
    act(() => {
      api.action?.onPress()
    })
    expect(undo).toHaveBeenCalledTimes(1)
    expect(api.message).toBe('Unrelated error')
    expect(api.action).toBeNull()

    // When the action handler surfaces a fresher toast, any stale queued message is dropped.
    act(() => {
      api.showToast({
        message: 'Sent "Yes"',
        action: { label: 'Undo', onPress: () => api.showToast('It was already sent.') }
      })
    })
    act(() => {
      api.showToast('Stale error')
    })
    act(() => {
      api.action?.onPress()
    })
    expect(api.message).toBe('It was already sent.')
    act(() => {
      api.showToast({ message: 'Sent "Next"', action: { label: 'Undo', onPress: () => {} } })
    })
    act(() => {
      vi.advanceTimersByTime(5_000)
    })
    expect(api.message).toBeNull()
  })

  it('STA-21775: ItemAskAnswers withholds inline chips without question-id capability and refuses post-close before commenting', async () => {
    const item = makeTestBotItem(3, {
      status: 'needs_you',
      question: {
        eventId: 'e9',
        text: 'Deploy now?',
        decisions: [{ question: 'Deploy now?', replies: [{ label: 'Yes', recommended: false }] }]
      }
    })
    const client = createFakeRpcClient()
    const captured: { send: (() => Promise<string | null>) | null } = { send: null }
    const renderWithCaps = (hostCapabilities: string[]) => {
      let renderer!: ReactTestRenderer
      act(() => {
        renderer = create(
          createElement(
            HostStatusGatesContext.Provider,
            { value: gatesWith(hostCapabilities) },
            createElement(ItemAskAnswers, {
              item,
              hostName: 'Studio',
              client,
              disabled: false,
              answer: (_toast, send) => {
                captured.send = send
              },
              onOpen: () => {}
            })
          )
        )
      })
      renderers.push(renderer)
      return renderer
    }
    expect(renderWithCaps([]).toJSON()).toBeNull()
    const withCaps = renderWithCaps([BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY])
    expect(JSON.stringify(withCaps.toJSON())).toContain('Yes')
    const yesChip = withCaps.root.find((node) => node.props.label === 'Yes')
    act(() => {
      yesChip.props.onPress()
    })
    expect(captured.send).not.toBeNull()
    const sendPromise = captured.send!()
    await Promise.resolve()
    const showReq = client.requests.find((r) => r.method === 'bots.items.owner.show')!
    showReq.resolve({
      id: '1',
      ok: true,
      result: { item: { ...item, status: 'done' }, events: [], hasMore: false }
    })
    expect(await sendPromise).toContain('changed')
    expect(client.requests.filter((r) => r.method === 'bots.items.owner.comment')).toEqual([])
  })

  it('STA-21777: stops retrying unsupported currentRequests RPC immediately and skips without capability', async () => {
    vi.useFakeTimers()
    let readerCalls = 0
    const readerErrors: unknown[] = []
    const reader = createAgentSessionCurrentRequestsReader({
      read: async () => {
        readerCalls += 1
        throw new RpcRefusedError('method_not_found', 'Method not found')
      },
      complete: () => {},
      replaceMarker: () => {},
      error: (err) => readerErrors.push(err)
    })
    reader.observe({
      contract: AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY,
      sessionId: 's1',
      epoch: '',
      publisher: '',
      revision: 0,
      owner: '',
      version: 'v1'
    })
    await vi.advanceTimersByTimeAsync(15_000)
    reader.invalidate()
    expect(readerCalls).toBe(1)
    expect(readerErrors).toHaveLength(1)

    // Capability-gated hook makes zero currentRequests calls when host only advertises statusFeed.
    const gatedClient = createFakeRpcClient()
    function HookHarness({ caps }: { caps: readonly string[] }) {
      useWaitingChatRequest(gatedClient, 's-gated')
      return createElement('View', { caps })
    }
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(
        createElement(
          HostStatusGatesContext.Provider,
          { value: gatesWith([AGENT_SESSION_STATUS_FEED_RUNTIME_CAPABILITY]) },
          createElement(HookHarness, { caps: [AGENT_SESSION_STATUS_FEED_RUNTIME_CAPABILITY] })
        )
      )
    })
    renderers.push(renderer)
    expect(gatedClient.requests.filter((r) => r.method === 'agentSession.currentRequests')).toEqual(
      []
    )

    // Direct read fails immediately on first method_not_found with zero retries.
    const rawClient = createFakeRpcClient()
    const first = readWaitingChatRequest(rawClient, 's-raw')
    await Promise.resolve()
    rawClient.requests[0]!.resolve({
      id: '1',
      ok: true,
      result: { ok: true, page: { fence: 1, items: [] } }
    })
    await Promise.resolve()
    await Promise.resolve()
    rawClient.requests[1]!.resolve({
      id: '2',
      ok: false,
      error: { code: 'method_not_found', message: 'not supported' }
    })
    await expect(first.result).rejects.toThrow()
    expect(
      rawClient.requests.filter((r) => r.method === 'agentSession.currentRequests')
    ).toHaveLength(1)
  })

  it('STA-21780: NeedsYouChips avoids React key collision when an option is literally labeled Other…', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        createElement(NeedsYouChips, {
          choices: [{ label: 'Other…', onPress: () => {} }],
          onOpen: () => {},
          title: 'Question',
          disabled: false
        })
      )
    })
    renderers.push(renderer)
    const duplicateKeyWarnings = errorSpy.mock.calls.filter((args) =>
      String(args[0]).includes('same key')
    )
    errorSpy.mockRestore()
    expect(duplicateKeyWarnings).toEqual([])
    expect(renderer.root.findAll((node) => String(node.type) === 'Chip')).toHaveLength(2)
  })
})
