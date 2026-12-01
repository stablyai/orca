// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentJournalSubmission } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionCommandOutcome } from '../../../../../shared/agent-session/view/structured-agent-session-composer'
import type { QueuedMessageCard } from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import { useNativeChatDraftEvents } from '../composer/editor/use-native-chat-draft-events'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import { useNativeChatStructuredComposerSend } from '../composer/submit/use-native-chat-structured-composer-send'
import { updateNativeChatComposerDraft } from '../drafts/native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from '../drafts/native-chat-draft-scope'
import { useNativeChatDraft } from '../drafts/use-native-chat-draft'
import type { StructuredAgentSessionPendingSend } from '../session/structured/delivery/structured-agent-session-pending-sends'
import { useNativeChatJustQueuedEnterSteer } from './use-native-chat-just-queued-enter-steer'
import type { StructuredAgentSessionQueuedMessagesController } from './use-structured-agent-session-queued-messages'

const NO_PENDING: readonly StructuredAgentSessionPendingSend[] = []
const NO_SUBMISSIONS: readonly AgentJournalSubmission[] = []
const EMPTY_CARDS: QueuedMessageCard[] = []
const NO_IMAGES = []
const noop = (): void => {}

function queuedCard(messageId: string, position: number, text: string): QueuedMessageCard {
  return { messageId, position, text, state: 'waiting', hold: 'turn' }
}

function createQueuedMessagesController(
  cards: QueuedMessageCard[],
  onSteer: (messageId: string) => void
): StructuredAgentSessionQueuedMessagesController {
  return {
    cards,
    queueCapable: true,
    clearCapable: false,
    pause: null,
    resume: async () => false,
    clear: async () => false,
    queuePending: null,
    pending: () => null,
    steer: async (messageId) => {
      onSteer(messageId)
    },
    remove: async () => {},
    editCapable: false,
    editor: undefined,
    edit: async () => {},
    steerHead: undefined,
    isWorking: true,
    holds: () => false,
    agentMail: [],
    agentMailEditable: () => false,
    mailLeads: false,
    stopping: false
  }
}

function createDeferredQueuedTransport(sessionId: string): {
  transport: NativeChatStructuredComposerTransport
  resolveRpc: (createdId?: string) => void
} {
  let resolveCommand: ((outcome: StructuredAgentSessionCommandOutcome) => void) | undefined
  let nextCreatedId = 'm1'

  const transport: NativeChatStructuredComposerTransport = {
    capturePresentation: () => () => true,
    send: (_text, _attachments, request) => {
      request?.onCreated?.(nextCreatedId)
      return 'queued'
    },
    dispatchCommand: (_text, onSent) => {
      // Clear the submitted composer draft while the send RPC remains in-flight, matching pending sends.
      onSent?.()
      return new Promise<StructuredAgentSessionCommandOutcome>((resolve) => {
        resolveCommand = resolve
      })
    },
    optionsSurface: {
      getSnapshot: () => [],
      setOption: async () => ({ snapshot: [] }),
      invokeAction: async () => ({ snapshot: [] }),
      subscribe: () => noop
    },
    optionSnapshot: [],
    onError: noop,
    runtime: 'local',
    sessionId,
    runtimeEnvironmentId: null
  }

  return {
    transport,
    resolveRpc: (createdId = 'm1') => {
      nextCreatedId = createdId
      resolveCommand?.({ handled: false, accepted: false, error: null })
    }
  }
}

function useJustQueuedHarness(props: {
  sessionId: string
  chatActive: boolean
  cards: QueuedMessageCard[]
  transport: NativeChatStructuredComposerTransport
  onSteer: (messageId: string) => void
}) {
  const draftScopeKey = structuredAgentSessionDraftScopeKey(props.sessionId)
  const { draft, setDraft, flushDraftAppends } = useNativeChatDraft(draftScopeKey, () => false)
  const steer = useNativeChatJustQueuedEnterSteer({
    sessionId: props.sessionId,
    chatActive: props.chatActive,
    isWorking: true,
    stopping: false,
    steerHeld: false,
    pending: NO_PENDING,
    submissions: NO_SUBMISSIONS,
    queuedMessages: createQueuedMessagesController(props.cards, props.onSteer)
  })
  const send = useNativeChatStructuredComposerSend({
    agent: 'claude',
    draftScopeKey,
    imageAttachments: NO_IMAGES,
    structuredTransport: props.transport,
    isComposing: () => false,
    clearSkillOrigin: noop,
    setDraft,
    setCaret: noop,
    justQueuedEnter: steer.composer
  })
  const draftEvents = useNativeChatDraftEvents({
    draft,
    setDraft,
    setCaret: noop,
    setActiveSuggestion: noop,
    handleDraftOrCaretChange: noop,
    flushDraftAppends,
    flushPendingAttachments: noop,
    onUserEdit: steer.composer.disarm
  })
  return { draft, send, draftEvents, trigger: steer.composer.trigger }
}

function startPendingSend() {
  updateNativeChatComposerDraft(
    structuredAgentSessionDraftScopeKey('session-1'),
    { text: 'follow up', images: [] },
    'immediate'
  )
  const steeredIds: string[] = []
  const onSteer = (messageId: string) => {
    steeredIds.push(messageId)
  }
  const { transport, resolveRpc } = createDeferredQueuedTransport('session-1')
  const hook = renderHook(useJustQueuedHarness, {
    initialProps: {
      sessionId: 'session-1',
      chatActive: true,
      cards: EMPTY_CARDS,
      transport,
      onSteer
    }
  })
  let sendPromise!: Promise<boolean>
  act(() => {
    sendPromise = hook.result.current.send('follow up')
  })
  expect(hook.result.current.draft).toBe('')
  return { ...hook, steeredIds, transport, onSteer, resolveRpc, sendPromise }
}

afterEach(() => {
  cleanup()
  for (const sessionId of ['session-1', 'session-2']) {
    updateNativeChatComposerDraft(
      structuredAgentSessionDraftScopeKey(sessionId),
      { text: '', images: [] },
      'immediate'
    )
  }
})

describe('useNativeChatJustQueuedEnterSteer async RPC race prevention', () => {
  it('steers the just-queued message once on empty Enter when no invalidating event occurred', async () => {
    const { result, rerender, steeredIds, transport, onSteer, resolveRpc, sendPromise } =
      startPendingSend()

    await act(async () => {
      resolveRpc('m1')
      await sendPromise
    })
    rerender({
      sessionId: 'session-1',
      chatActive: true,
      cards: [queuedCard('m1', 1, 'follow up')],
      transport,
      onSteer
    })

    let first = false
    let second = false
    act(() => {
      first = result.current.trigger()
      second = result.current.trigger()
    })
    expect(first).toBe(true)
    expect(second).toBe(false)
    expect(steeredIds).toEqual(['m1'])
  })

  it('does not steer after typing and deleting back to empty before the RPC resolves', async () => {
    const { result, rerender, steeredIds, transport, onSteer, resolveRpc, sendPromise } =
      startPendingSend()

    const input = document.createElement('textarea')
    act(() => {
      input.value = 'x'
      input.selectionStart = 1
      result.current.draftEvents.onDraftChange('x', input)
    })
    act(() => {
      input.value = ''
      input.selectionStart = 0
      result.current.draftEvents.onDraftChange('', input)
    })
    expect(result.current.draft).toBe('')

    await act(async () => {
      resolveRpc('m1')
      await sendPromise
    })
    rerender({
      sessionId: 'session-1',
      chatActive: true,
      cards: [queuedCard('m1', 1, 'follow up')],
      transport,
      onSteer
    })

    let triggered = false
    act(() => {
      triggered = result.current.trigger()
    })
    expect(triggered).toBe(false)
    expect(steeredIds).toEqual([])
  })

  it('does not steer after switching to another session and back before the RPC resolves', async () => {
    const { result, rerender, steeredIds, transport, onSteer, resolveRpc, sendPromise } =
      startPendingSend()

    rerender({ sessionId: 'session-2', chatActive: true, cards: EMPTY_CARDS, transport, onSteer })
    rerender({ sessionId: 'session-1', chatActive: true, cards: EMPTY_CARDS, transport, onSteer })

    await act(async () => {
      resolveRpc('m1')
      await sendPromise
    })
    rerender({
      sessionId: 'session-1',
      chatActive: true,
      cards: [queuedCard('m1', 1, 'follow up')],
      transport,
      onSteer
    })

    let triggered = false
    act(() => {
      triggered = result.current.trigger()
    })
    expect(triggered).toBe(false)
    expect(steeredIds).toEqual([])
  })

  it('does not steer after tab hide or split focus loss and refocus before the RPC resolves', async () => {
    const { result, rerender, steeredIds, transport, onSteer, resolveRpc, sendPromise } =
      startPendingSend()

    rerender({ sessionId: 'session-1', chatActive: false, cards: EMPTY_CARDS, transport, onSteer })
    rerender({ sessionId: 'session-1', chatActive: true, cards: EMPTY_CARDS, transport, onSteer })

    await act(async () => {
      resolveRpc('m1')
      await sendPromise
    })
    rerender({
      sessionId: 'session-1',
      chatActive: true,
      cards: [queuedCard('m1', 1, 'follow up')],
      transport,
      onSteer
    })

    let triggered = false
    act(() => {
      triggered = result.current.trigger()
    })
    expect(triggered).toBe(false)
    expect(steeredIds).toEqual([])
  })
})
