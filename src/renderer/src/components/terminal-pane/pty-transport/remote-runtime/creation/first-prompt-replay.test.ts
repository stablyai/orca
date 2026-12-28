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
