import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import { EMPTY_STRUCTURED_AGENT_SESSION } from '#shared/agent-session/view/live-read/structured-agent-session-reducer'
import {
  createStructuredAgentSessionOptionState,
  type StructuredAgentSessionOptionState
} from '#shared/agent-session/options/structured-agent-session-options'
import {
  createStructuredSessionSelectionController,
  type SelectionOutcome
} from '#shared/agent-session/options/selection/structured-agent-session-selection-operations'
import { createStructuredAgentSessionOptionsWriteOwner } from '#shared/agent-session/options/reconciliation/structured-agent-session-options-write-owner'
import {
  structuredAgentSessionMessageSendControl,
  structuredAgentSessionOptionView
} from '#shared/agent-session/options/view/structured-agent-session-option-view'
import { structuredAgentSessionOptionSnapshot } from '#shared/agent-session/options/view/structured-agent-session-option-snapshot'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { useMobileStructuredSendWithOutcome } from './use-mobile-structured-send-with-outcome'

type SendOutcome = 'accepted' | 'queued'

const sendMessage = vi.hoisted(() =>
  vi.fn(
    async (_args?: {
      onAccepted?: (cursor: AgentJournalCursor | undefined) => void
    }): Promise<SendOutcome> => 'accepted'
  )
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
  state.working = undefined
  sendMessage.mockReset()
  sendMessage.mockImplementation(async (): Promise<SendOutcome> => 'accepted')
})

function mountSender(options: {
  modeOutcome?: SelectionOutcome
  commandPending?: { current: boolean }
  queueCapable?: boolean
  queueFollowUps?: boolean
  switchProvider?: boolean
  targetSelection?: { agent: string; options?: Record<string, string> }
  accept?: (send: { clientMessageId: string }, images?: string[]) => void
  acknowledge?: (clientMessageId: string, cursor?: AgentJournalCursor) => void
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
  const accept = vi.fn(options.accept)
  const acknowledge = vi.fn(options.acknowledge)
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
      acknowledge,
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

it('draws a follow-up as sent only while the chat is idle', async () => {
  let finish: (outcome: 'accepted' | 'queued') => void = () => {}
  sendMessage.mockImplementation(
    () =>
      new Promise<SendOutcome>((resolve) => {
        finish = resolve
      })
  )
  const flush = () =>
    act(async () => {
      await Promise.resolve()
    })

  state.working = true
  const busy = mountSender({ queueCapable: true, queueFollowUps: true })
  const busySend = busy.send('wait for this turn')
  await flush()
  expect(busy.accept).not.toHaveBeenCalled()
  await act(async () => {
    finish('queued')
    await busySend
  })
  expect(busy.accept).not.toHaveBeenCalled()
  act(() => renderer?.unmount())

  state.working = undefined
  const idle = mountSender({ queueCapable: true, queueFollowUps: true })
  const idleSend = idle.send('start this turn')
  await flush()
  expect(idle.accept).toHaveBeenCalledOnce()
  await act(async () => {
    finish('accepted')
    expect(await idleSend).toBe('accepted')
  })

  state.working = true
  const steer = mountSender({ queueCapable: true, queueFollowUps: false })
  const steerSend = steer.send('send into the turn')
  await flush()
  expect(steer.accept).toHaveBeenCalledOnce()
  await act(async () => {
    finish('accepted')
    await steerSend
  })
  act(() => renderer?.unmount())

  // The host records the row before it answers, as the real send does.
  const cursor = { epoch: 'turn', sequence: 4 }
  const drawn = new Set<string>()
  let kept: AgentJournalCursor | undefined
  sendMessage.mockImplementation(
    (args) =>
      new Promise<SendOutcome>((resolve) => {
        args?.onAccepted?.(cursor)
        finish = resolve
      })
  )
  state.working = true
  const taken = mountSender({
    queueCapable: true,
    queueFollowUps: true,
    accept: (send) => {
      drawn.add(send.clientMessageId)
    },
    acknowledge: (id, noted) => {
      if (!drawn.has(id)) {
        return
      }
      kept = noted
    }
  })
  const takenSend = taken.send('the turn had already finished')
  await flush()
  expect(taken.accept).not.toHaveBeenCalled()
  await act(async () => {
    finish('accepted')
    expect(await takenSend).toBe('accepted')
  })
  expect(kept).toEqual(cursor)
  state.working = undefined
})
