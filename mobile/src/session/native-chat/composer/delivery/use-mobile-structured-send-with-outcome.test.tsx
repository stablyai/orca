import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { EMPTY_STRUCTURED_AGENT_SESSION } from '../../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import {
  createStructuredAgentSessionOptionState,
  type StructuredAgentSessionOptionState
} from '../../../../../../src/shared/agent-session/options/structured-agent-session-options'
import { createStructuredSessionSelectionController } from '../../../../../../src/shared/agent-session/options/selection/structured-agent-session-selection-operations'
import {
  structuredAgentSessionMessageSendControl,
  structuredAgentSessionOptionView
} from '../../../../../../src/shared/agent-session/options/view/structured-agent-session-option-view'
import { structuredAgentSessionOptionSnapshot } from '../../../../../../src/shared/agent-session/options/view/structured-agent-session-option-snapshot'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { useMobileStructuredSendWithOutcome } from './use-mobile-structured-send-with-outcome'

const sendMessage = vi.hoisted(() => vi.fn(async () => 'accepted' as const))

vi.mock('../../agent-session/mobile-structured-agent-session-send', () => ({
  sendMobileStructuredAgentSessionMessage: sendMessage
}))
vi.mock('../../../../host-update-notice/HostUpdateNotice', () => ({
  useHostUpdateToast: () => ({ message: '' })
}))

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

let renderer: ReactTestRenderer | undefined

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  sendMessage.mockClear()
})

function mountSender(options: {
  acceptModeSwitch?: boolean
  commandPending?: { current: boolean }
}) {
  const selectionController = createStructuredSessionSelectionController(() => {})
  const baseOptionState: StructuredAgentSessionOptionState = {
    ...createStructuredAgentSessionOptionState('claude', null),
    interactionModeSupported: true,
    optionsAnswerPresent: true,
    acceptedInputSources: {}
  }
  const snapshot = structuredAgentSessionOptionSnapshot(baseOptionState)
  const setOption = vi.fn(async (id: string, value: string | boolean) => {
    if (options.acceptModeSwitch === false) {
      return false
    }
    const op = selectionController.issue(id, String(value), null)
    selectionController.settle(op, { kind: 'accepted', options: { [id]: String(value) } })
    return true
  })
  const sendSelection = () =>
    structuredAgentSessionMessageSendControl(
      structuredAgentSessionOptionView(baseOptionState, undefined, selectionController.overlay()),
      false
    )

  let send!: ReturnType<typeof useMobileStructuredSendWithOutcome>
  const accept = vi.fn()
  function Harness(): null {
    send = useMobileStructuredSendWithOutcome({
      agent: 'claude',
      client,
      sessionId: 'session-1',
      enabled: true,
      queueCapable: false,
      queueFollowUps: false,
      commandsWait: false,
      stateRef: { current: state },
      stopping: false,
      queueSendsNext: false,
      accept,
      acknowledge: vi.fn(),
      reject: vi.fn(),
      holdUnconfirmed: vi.fn(),
      commandPending: options.commandPending ?? { current: false },
      onClearSent: () => () => {},
      sendsOut: { trackSend: (fn) => fn, sending: () => false },
      controller: {
        snapshot,
        setOption,
        invokeAction: vi.fn(async () => false),
        conversationCommands: []
      },
      onSendError: vi.fn(),
      sendSelection,
      hostSupport: { sendSkills: true, sendsWithoutFence: false }
    })
    return null
  }
  act(() => {
    renderer = create(createElement(Harness))
  })
  return { send, accept, setOption }
}

it('switches mode through the real selection controller overlay before capturing sendSelection', async () => {
  const { send, setOption } = mountSender({ acceptModeSwitch: true })

  const outcome = await send('/plan describe the architecture', undefined, undefined, [
    { path: '/tmp/shot.png', previewUri: 'file:///tmp/shot.png' }
  ])
  expect(outcome).toBe('accepted')
  expect(setOption).toHaveBeenCalledWith('interactionMode', 'plan')
  expect(sendMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      text: 'describe the architecture',
      selection: { interactionMode: 'plan' },
      attachments: [{ path: '/tmp/shot.png', previewUri: 'file:///tmp/shot.png' }]
    })
  )
})

it('aborts without sending or mutating mode when mode switch is refused or a command is already pending', async () => {
  const first = mountSender({ acceptModeSwitch: false })
  expect(await first.send('/plan describe the architecture')).toBe('rejected')
  expect(first.setOption).toHaveBeenCalledWith('interactionMode', 'plan')
  expect(first.accept).not.toHaveBeenCalled()
  expect(sendMessage).not.toHaveBeenCalled()

  act(() => renderer?.unmount())
  const second = mountSender({ acceptModeSwitch: true, commandPending: { current: true } })
  expect(await second.send('/plan describe the architecture')).toBe('rejected')
  expect(second.setOption).not.toHaveBeenCalled()
  expect(second.accept).not.toHaveBeenCalled()
  expect(sendMessage).not.toHaveBeenCalled()
})

it('preserves a picked /plan skill with arguments without switching mode', async () => {
  const { send, setOption } = mountSender({ acceptModeSwitch: true })
  const outcome = await send(
    '/plan describe the architecture',
    undefined,
    undefined,
    [],
    [{ name: 'plan', path: '/skills/plan/SKILL.md' }]
  )
  expect(outcome).toBe('accepted')
  expect(setOption).not.toHaveBeenCalled()
  expect(sendMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      text: '/plan describe the architecture',
      selection: {}
    })
  )
})
