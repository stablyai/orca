import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { EMPTY_STRUCTURED_AGENT_SESSION } from '../../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { AgentSessionWriteFailure } from '../../../../../../src/shared/agent-session/failures/agent-session-write-failure'
import { AGENT_SESSION_PHONE_THREAD_GOAL_RUNTIME_CAPABILITY } from '../../../../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { structuredAgentSessionHostSupport } from '../../agent-session/mobile-structured-agent-session-host-support'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { StructuredAgentSessionMutationResult } from '../../agent-session/mobile-structured-agent-session-rpc'
import { useMobileStructuredThreadGoal } from '../../input/tasks/use-mobile-structured-thread-goal'
import type { MobileNativeChatSendIntent } from '../delivery/mobile-native-chat-send'
import { useMobileStructuredSendWithOutcome } from '../delivery/use-mobile-structured-send-with-outcome'
import { useMobileNativeChatComposerGoalMode } from './use-mobile-native-chat-composer-goal-mode'

vi.mock('lucide-react-native', () => ({ Goal: 'Goal' }))
vi.mock('../../input/tasks/MobileNativeChatThreadGoalStrip', () => ({
  MobileNativeChatThreadGoalStrip: 'GoalStrip'
}))
vi.mock('./MobileNativeChatComposerModeChip', () => ({ MobileNativeChatComposerModeChip: 'Chip' }))
vi.mock('../../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../../../../host-update-notice/HostUpdateNotice', () => ({
  useHostUpdateToast: () => ({ message: '' })
}))
vi.mock('../../../../worktree/execution-hosts/workspace-server-context', () => ({
  useRouteRelaysCapability: () => true
}))

type GoalMode = ReturnType<typeof useMobileNativeChatComposerGoalMode>
type ComposerSend = (text: string, intent?: MobileNativeChatSendIntent) => Promise<boolean>
let renderer: ReactTestRenderer | undefined
let shown: { goalMode: GoalMode; send: ComposerSend } | undefined

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  shown = undefined
})

const state = { ...EMPTY_STRUCTURED_AGENT_SESSION, fence: 1, status: 'ready' as const }
const client: RpcClient = {
  sendRequest: vi.fn(),
  subscribe: vi.fn(),
  updateTerminalSubscriptionViewport: vi.fn(),
  getState: vi.fn(),
  getReconnectAttempt: vi.fn(),
  getLastConnectedAt: vi.fn(),
  onStateChange: vi.fn(),
  notifyForeground: vi.fn(),
  close: vi.fn()
}

// The phone's goal path as the chat wires it: the host's refusal, the chat's send, and the composer's goal mode.
function PhoneChat({ refusal }: { refusal: AgentSessionWriteFailure }): null {
  const goal = useMobileStructuredThreadGoal(
    {
      hostSupport: structuredAgentSessionHostSupport([
        AGENT_SESSION_PHONE_THREAD_GOAL_RUNTIME_CAPABILITY
      ]),
      enabled: true,
      connected: true,
      onSendError: () => {},
      agent: 'codex'
    },
    state,
    {
      sessionKey: 'chat-1',
      report: { support: { current: null }, reported: undefined },
      turnId: null,
      workingStartedAt: null,
      working: false,
      mutate: async <T,>(): Promise<StructuredAgentSessionMutationResult<T>> => ({
        status: 'rejected',
        failure: refusal
      }),
      commands: {}
    }
  )
  const sendWithOutcome = useMobileStructuredSendWithOutcome({
    agent: 'codex',
    client,
    sessionId: 'session-1',
    enabled: true,
    queueCapable: false,
    queueFollowUps: false,
    commandsWait: false,
    stateRef: { current: state },
    stopping: false,
    queueSendsNext: false,
    accept: vi.fn(),
    acknowledge: vi.fn(),
    reject: vi.fn(),
    holdUnconfirmed: vi.fn(),
    commandPending: { current: false },
    onClearSent: () => () => {},
    sendsOut: { trackSend: (send) => send, sending: () => false },
    controller: {
      snapshot: [],
      setOption: vi.fn(),
      invokeAction: vi.fn(),
      conversationCommands: [],
      ...goal.commands
    },
    onSendError: () => {}
  })
  shown = {
    goalMode: useMobileNativeChatComposerGoalMode(
      { threadGoal: goal.threadGoal },
      false,
      'surface-1'
    ),
    send: async (text, intent) =>
      (await sendWithOutcome(text, undefined, undefined, [], [], intent)) === 'accepted'
  }
  return null
}

async function goalModeAfterRefusal(refusal: AgentSessionWriteFailure): Promise<GoalMode> {
  act(() => {
    renderer = create(createElement(PhoneChat, { refusal }))
  })
  act(() => shown?.goalMode.menu?.enter?.())
  expect(shown?.goalMode.chip).not.toBeNull()
  await act(async () => {
    const { goalMode, send } = shown!
    expect(await goalMode.send(send, 'ship the release')).toBe(false)
  })
  return shown!.goalMode
}

it('leaves goal mode when the agent config turns goals off', async () => {
  const goalMode = await goalModeAfterRefusal({
    kind: 'refused',
    code: 'agent_session_operation_invalid',
    details: { reason: 'goalsDisabled' }
  })
  expect(goalMode.chip).toBeNull()
  expect(goalMode.placeholder).toBeUndefined()
})

it('stays in goal mode for any other goal refusal', async () => {
  const goalMode = await goalModeAfterRefusal({
    kind: 'refused',
    code: 'agent_session_operation_invalid',
    details: { reason: 'providerRejected' }
  })
  expect(goalMode.chip).not.toBeNull()
})
