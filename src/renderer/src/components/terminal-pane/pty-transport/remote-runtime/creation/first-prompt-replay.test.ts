import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { createRemoteRuntimeTransportMocks } from '@/components/terminal-pane/pty-transport/remote/remote-runtime-pty-transport-test-harness'
import type { MultiplexSubscriptionCallbacks } from '@/components/terminal-pane/pty-transport/remote/remote-runtime-pty-transport-stream-fixtures'

const typedIn = vi.hoisted(() =>
  vi.fn(async (_prompt: { content: string; submit: boolean }) => true)
)

vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => ({ tabsByWorktree: {} }), subscribe: () => () => {} }
}))
vi.mock('@/lib/agent-session/launch/prompt/agent-launch-prompt-delivery', () => ({
  deliverLaunchPromptToAgentTab: typedIn,
  seedNativeChatLaunchDraftForAgentTab: () => {}
}))
vi.mock('@/lib/agent-session/launch/new-tab/web-host-agent-launch-completion', () => ({
  completeWebHostAgentLaunch: () => {}
}))

let callbacks: MultiplexSubscriptionCallbacks = null
const bridge = createRemoteRuntimeTransportMocks({
  getCallbacks: () => callbacks,
  setCallbacks: (next) => {
    callbacks = next
  },
  getResolvedPaneHandle: () => 'terminal-1',
  setResolvedPaneHandle: () => {}
})

beforeEach(bridge.resetRemoteRuntimeTransport)
afterEach(() => vi.unstubAllGlobals())

/** An older host that runs the first create but loses its answer. */
function loseFirstCreateAnswer(): string[] {
  const commands: string[] = []
  bridge.runtimeCall.mockImplementation(async ({ method, params }) => {
    if (method === 'status.get') {
      const capabilities = ['terminal.create-idempotency.v2']
      const versions = { runtimeProtocolVersion: 3, minCompatibleRuntimeClientVersion: 1 }
      return { ok: true, result: { runtimeId: 'host', capabilities, ...versions } }
    }
    if (method === 'terminal.create') {
      commands.push(params.command)
      if (commands.length === 1) {
        throw new Error('remote runtime connection closed')
      }
    }
    return { ok: true, result: { terminal: { handle: 'terminal-1' } } }
  })
  return commands
}

it.each([
  // Before the create, each open plans the opposite; only the launch that ran knows how its prompt went.
  { delivery: 'draft', command: 'claude --prefill FIX', legacyPaste: null, typed: [] },
  { delivery: 'auto-submit', command: 'claude', legacyPaste: 'FIX', typed: [['FIX', true]] }
] as const)(
  'gives the agent its $delivery prompt once when the pane is opened again after a lost answer',
  async ({ delivery, command, legacyPaste, typed }) => {
    const commands = loseFirstCreateAnswer()
    const { createRemoteRuntimePtyTransport } =
      await import('@/components/terminal-pane/pty-transport/remote-runtime/remote-runtime-pty-transport')
    const launchConfig = { agentCommand: 'claude', agentArgs: '', agentEnv: {} }
    const transport = createRemoteRuntimePtyTransport('env-1', {
      worktreeId: 'wt-1',
      tabId: 'tab-1',
      leafId: 'pane:1',
      command,
      launchAgent: 'claude',
      launchToken: 'launch-1',
      freshAgentLaunch: {
        prompt: 'FIX',
        promptDelivery: delivery,
        recovery: true,
        legacy: () => ({
          startupPlan: {
            agent: 'claude',
            launchCommand: command,
            expectedProcess: 'claude',
            followupPrompt: legacyPaste,
            launchConfig
          },
          pasteDraftAfterLaunch: legacyPaste,
          submitPastedPrompt: legacyPaste !== null
        })
      }
    })
    onTestFinished(() => transport.destroy?.())

    void transport.connect({ url: '', callbacks: {} })
    await vi.waitFor(() => expect(commands).toHaveLength(1))
    void transport.connect({ url: '', callbacks: {} })
    await vi.waitFor(() => expect(bridge.subscribeFrameCount()).toBe(1))

    expect(commands).toEqual([command, command])
    expect(typedIn.mock.calls.map(([{ content, submit }]) => [content, submit])).toEqual(typed)
  }
)

// Which request starts the agent depends on the host's settings, so a repeat must not choose again.
it.each([
  { readable: 'only after the lost answer', atFirst: false, method: 'terminal.create' },
  { readable: 'only at first', atFirst: true, method: 'terminal.createAgentSession' }
])('asks for the same agent again when settings are readable $readable', async (host) => {
  const creates: { method: string; params: object }[] = []
  bridge.runtimeCall.mockImplementation(async ({ method, params }) => {
    if (method === 'status.get') {
      const capabilities = [
        'terminal.create-idempotency.v2',
        'agent-session.host-authority.v1',
        'agent-session.create-options.v1',
        'settings.agent-launch.v1'
      ]
      const versions = { runtimeProtocolVersion: 3, minCompatibleRuntimeClientVersion: 1 }
      return { ok: true, result: { runtimeId: 'host', capabilities, ...versions } }
    }
    if (method.startsWith('terminal.create')) {
      creates.push({ method, params })
      if (creates.length === 1) {
        throw new Error('remote runtime connection closed')
      }
    }
    return { ok: true, result: { terminal: { handle: 'terminal-1' }, disposition: 'created' } }
  })
  const openStream = bridge.runtimeSubscribe.getMockImplementation()!
  bridge.runtimeSubscribe.mockImplementation(async (request, listener) => {
    if (request.method !== 'settings.getAgentLaunch') {
      return openStream(request, listener)
    }
    const isFirstTry = creates.length === 0
    const answer =
      isFirstTry === host.atFirst
        ? { ok: true, result: { settings: { agentDefaultArgs: { claude: '--verbose' } } } }
        : { ok: false, error: { code: 'runtime_error', message: 'unreadable' } }
    setTimeout(() => listener.onResponse(answer))
    return { unsubscribe: () => {}, sendBinary: () => {} }
  })
  const { createRemoteRuntimePtyTransport } =
    await import('@/components/terminal-pane/pty-transport/remote-runtime/remote-runtime-pty-transport')
  const transport = createRemoteRuntimePtyTransport('env-1', {
    worktreeId: 'wt-1',
    tabId: 'tab-1',
    leafId: 'pane:1',
    command: 'claude FIX',
    launchAgent: 'claude',
    launchToken: 'launch-1',
    freshAgentLaunch: {
      prompt: 'FIX',
      promptDelivery: 'auto-submit',
      actionAgentArgs: '--act',
      recovery: true,
      legacy: () => ({
        startupPlan: {
          agent: 'claude',
          launchCommand: 'claude FIX',
          expectedProcess: 'claude',
          followupPrompt: null,
          launchConfig: { agentCommand: 'claude', agentArgs: '', agentEnv: {} }
        },
        pasteDraftAfterLaunch: null,
        submitPastedPrompt: false
      })
    }
  })
  onTestFinished(() => transport.destroy?.())

  void transport.connect({ url: '', callbacks: {} })
  await vi.waitFor(() => expect(creates).toHaveLength(1))
  void transport.connect({ url: '', callbacks: {} })
  await vi.waitFor(() => expect(bridge.subscribeFrameCount()).toBe(1))

  expect(creates.map(({ method }) => method)).toEqual([host.method, host.method])
  const [first, repeat] = creates.map(({ params }) => params)
  expect(repeat).toEqual(
    host.method === 'terminal.create' ? { ...first, reconcileExisting: true } : first
  )
})
