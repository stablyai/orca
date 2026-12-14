import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { EMPTY_STRUCTURED_AGENT_SESSION } from '../../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import {
  createStructuredAgentSessionOptionState,
  type StructuredAgentSessionOptionState
} from '../../../../../../src/shared/agent-session/options/structured-agent-session-options'
import {
  createStructuredSessionSelectionController,
  type SelectionOutcome
} from '../../../../../../src/shared/agent-session/options/selection/structured-agent-session-selection-operations'
import { createStructuredAgentSessionOptionsWriteOwner } from '../../../../../../src/shared/agent-session/options/reconciliation/structured-agent-session-options-write-owner'
import {
  structuredAgentSessionMessageSendControl,
  structuredAgentSessionOptionView
} from '../../../../../../src/shared/agent-session/options/view/structured-agent-session-option-view'
import { structuredAgentSessionOptionSnapshot } from '../../../../../../src/shared/agent-session/options/view/structured-agent-session-option-snapshot'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { useMobileStructuredSendWithOutcome } from './use-mobile-structured-send-with-outcome'

const sendMessage = vi.hoisted(() =>
  vi.fn(async (_args?: Record<string, unknown>) => 'accepted' as const)
)
vi.mock('../../agent-session/mobile-structured-agent-session-send', () => ({
  sendMobileStructuredAgentSessionMessage: sendMessage
}))
vi.mock('../../../../host-update-notice/HostUpdateNotice', () => ({
  useHostUpdateToast: () => ({ message: '' })
}))

const state = { ...EMPTY_STRUCTURED_AGENT_SESSION, fence: 1, status: 'ready' as const }
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests stub sendMobileStructuredAgentSessionMessage so RpcClient methods are never invoked.
const client = {} as RpcClient
let renderer: ReactTestRenderer | undefined

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  sendMessage.mockClear()
})

function mountSender(options: {
  modeOutcome?: SelectionOutcome
  commandPending?: { current: boolean }
  queueCapable?: boolean
  queueFollowUps?: boolean
  switchProvider?: boolean
  targetSelection?: { agent: string; options?: Record<string, string> }
}) {
  const selectionController = createStructuredSessionSelectionController(() => {})
  const baseOptionState: StructuredAgentSessionOptionState = {
    ...createStructuredAgentSessionOptionState('claude', null),
    interactionModeSupported: true,
    optionsAnswerPresent: true,
    acceptedInputSources: {}
  }
  const snapshot = structuredAgentSessionOptionSnapshot(baseOptionState)
  const view = () =>
    structuredAgentSessionOptionView(baseOptionState, undefined, selectionController.overlay())
  const writer = createStructuredAgentSessionOptionsWriteOwner(() => ({
    controller: selectionController,
    record: baseOptionState.record,
    view: view(),
    snapshot,
    ready: true,
    providerStarting: false,
    existingChat: true,
    isCurrentContext: () => true,
    flush: () => {
      selectionController.flush(
        async (op) => options.modeOutcome ?? { kind: 'accepted', options: { [op.key]: op.value } }
      )
    },
    revalidate: () => {},
    revalidateOn: 'refused-current'
  }))
  const setOption = vi.fn(writer.setOption)
  const accept = vi.fn()
  const onSendError = vi.fn()
  let send!: ReturnType<typeof useMobileStructuredSendWithOutcome>
  function Harness(props: { sessionId?: string }): null {
    send = useMobileStructuredSendWithOutcome({
      agent: 'claude',
      client,
      sessionId: props.sessionId ?? 'session-1',
      enabled: true,
      queueCapable: options.queueCapable ?? false,
      queueFollowUps: options.queueFollowUps ?? false,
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
      onSendError,
      sendSelection: () => structuredAgentSessionMessageSendControl(view(), false),
      targetSelection: options.targetSelection,
      hostSupport: {
        sendSkills: true,
        sendsWithoutFence: false,
        switchProvider: options.switchProvider ?? false
      }
    })
    return null
  }
  act(() => {
    renderer = create(createElement(Harness))
  })
  return {
    send,
    accept,
    setOption,
    onSendError,
    rerender: (sessionId: string) =>
      act(() => renderer?.update(createElement(Harness, { sessionId })))
  }
}

it('switches mode through the real write owner and selection overlay before capturing sendSelection', async () => {
  const { send } = mountSender({})
  const outcome = await send('/plan describe the architecture', undefined, undefined, [
    { path: '/tmp/shot.png', previewUri: 'file:///tmp/shot.png' }
  ])
  expect(outcome).toBe('accepted')
  expect(sendMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      text: 'describe the architecture',
      selection: { interactionMode: 'plan' },
      attachments: [{ path: '/tmp/shot.png', previewUri: 'file:///tmp/shot.png' }]
    })
  )
})

it('aborts without sending when mode switch is refused, unknown, superseded, oversized, or a command is pending', async () => {
  for (const modeOutcome of [
    { kind: 'refused' } as const,
    { kind: 'unknown' } as const,
    { kind: 'superseded' } as const
  ]) {
    const sender = mountSender({ modeOutcome })
    expect(await sender.send('/plan describe the architecture')).toBe('rejected')
    expect(sender.accept).not.toHaveBeenCalled()
    expect(sendMessage).not.toHaveBeenCalled()
    if (modeOutcome.kind === 'unknown') {
      expect(sender.onSendError).toHaveBeenCalledWith(
        "Orca couldn't confirm what happened. Check the chat."
      )
    } else {
      expect(sender.onSendError).not.toHaveBeenCalled()
    }
    act(() => renderer?.unmount())
  }

  const oversized = mountSender({})
  expect(await oversized.send(`/plan ${'a'.repeat(300_000)}`)).toBe('rejected')
  expect(oversized.setOption).not.toHaveBeenCalled()
  expect(oversized.onSendError).toHaveBeenCalled()
  expect(sendMessage).not.toHaveBeenCalled()
  act(() => renderer?.unmount())

  const pending = mountSender({ commandPending: { current: true } })
  expect(await pending.send('/plan describe the architecture')).toBe('rejected')
  expect(pending.setOption).not.toHaveBeenCalled()
  expect(sendMessage).not.toHaveBeenCalled()
})

it('preserves a picked /plan skill with arguments without switching mode', async () => {
  const { send, setOption } = mountSender({})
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
    expect.objectContaining({ text: '/plan describe the architecture', selection: {} })
  )
})

it('handles cross-agent targetSelection, optionsAgent, legacy rejection, approval pin, and stale scope', async () => {
  const target = { agent: 'codex', options: { model: 'gpt-6.3-astra' } }
  const { send } = mountSender({
    queueCapable: true,
    queueFollowUps: false,
    switchProvider: true,
    targetSelection: target
  })
  expect(await send('switch to codex')).toBe('accepted')
  expect(sendMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      text: 'switch to codex',
      delivery: 'queue-if-active',
      targetSelection: target
    })
  )
  const sent = sendMessage.mock.calls[0]?.[0]
  expect([sent?.selection, sent?.options, sent?.optionsAgent]).toEqual([
    undefined,
    undefined,
    undefined
  ])
  sendMessage.mockClear()
  act(() => renderer?.unmount())

  const v2 = mountSender({ switchProvider: true })
  expect(await v2.send('stay on claude')).toBe('accepted')
  expect(sendMessage).toHaveBeenCalledWith(
    expect.objectContaining({ targetSelection: { agent: 'claude' }, optionsAgent: 'claude' })
  )
  sendMessage.mockClear()
  act(() => renderer?.unmount())

  const legacy = mountSender({ switchProvider: false })
  expect(await legacy.send('legacy send')).toBe('accepted')
  expect([
    sendMessage.mock.calls[0]?.[0]?.targetSelection,
    sendMessage.mock.calls[0]?.[0]?.optionsAgent
  ]).toEqual([undefined, undefined])
  sendMessage.mockClear()
  expect(
    await legacy.send('queued', undefined, undefined, [], [], {
      targetSelection: { agent: 'codex' }
    })
  ).toBe('rejected')
  expect(sendMessage).not.toHaveBeenCalled()
  expect(legacy.onSendError).toHaveBeenCalled()
  expect(
    await legacy.send('same', undefined, undefined, [], [], {
      targetSelection: { agent: 'claude' }
    })
  ).toBe('accepted')
  act(() => renderer?.unmount())

  sendMessage.mockClear()
  const sw = mountSender({
    switchProvider: true,
    queueCapable: true,
    targetSelection: { agent: 'codex' }
  })
  expect(await sw.send('/plan design this')).toBe('accepted')
  expect(sw.setOption).not.toHaveBeenCalled()
  expect(sendMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      text: '/plan design this',
      targetSelection: { agent: 'codex' },
      delivery: 'queue-if-active'
    })
  )
  sendMessage.mockClear()
  expect(await sw.send('no', undefined, undefined, [], [], { message: true })).toBe('accepted')
  expect(sendMessage).toHaveBeenCalledWith(
    expect.objectContaining({ targetSelection: { agent: 'claude' } })
  )
  sendMessage.mockClear()
  sw.rerender('session-2')
  expect(await sw.send('late', undefined, undefined, [], [], { message: true })).toBe('rejected')
  expect(sendMessage).not.toHaveBeenCalled()
})
