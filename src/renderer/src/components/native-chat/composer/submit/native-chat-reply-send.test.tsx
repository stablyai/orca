// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearNativeChatComposerDraftsForTests } from '../../drafts/native-chat-draft-reset'
import { hydrateNativeChatComposerDrafts } from '../../drafts/native-chat-composer-draft-load'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '../../drafts/native-chat-composer-draft-storage'
import { useNativeChatDraft } from '../../drafts/use-native-chat-draft'
import { deleteNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-removal'
import { createStructuredAgentSessionOptionState } from '../../../../../../shared/agent-session/options/structured-agent-session-options'
import { structuredAgentSessionOptionSnapshot } from '../../../../../../shared/agent-session/options/view/structured-agent-session-option-snapshot'
import { dispatchStructuredAgentSessionComposerCommand } from '../../../../../../shared/agent-session/view/structured-agent-session-composer'
import type { NativeChatStructuredComposerTransport } from './native-chat-structured-composer-transport'
import { useNativeChatStructuredComposerSend } from './use-native-chat-structured-composer-send'
import { useNativeChatPtyComposerSend } from './use-native-chat-pty-composer-send'
import { getNativeChatAnnotationsStore } from '../../annotations/native-chat-annotations-store'
import { restoreNativeChatPtyAnnotationMessage } from '../../annotations/native-chat-pty-annotation-retry'
import { useNativeChatPendingDelivery } from '../../session/terminal/delivery/use-native-chat-pending-delivery'
import { readNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-store'
import {
  dispatchNativeChatStructuredComposerText,
  structuredDeliveryCallbacks
} from './native-chat-structured-composer-dispatch'
import { prepareNativeChatAnnotatedMessage } from '../../annotations/native-chat-annotation-delivery'
import type { NativeChatResolvedTarget } from './native-chat-composer-target'
import {
  cancelNativeChatReplyTarget,
  nativeChatReplyTargetFromSentText,
  readNativeChatReplyTarget,
  resetNativeChatReplyTargetsForTests,
  setNativeChatReplyTarget
} from '../reply/native-chat-reply-target'
import { withNativeChatReplyContext } from '../reply/native-chat-reply-quote'
import { classifyNativeChatSend } from '../../../../../../shared/native-chat/input/commands/native-chat-slash-commands'
import { updateNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-store'

vi.mock('@/components/native-chat/telemetry/native-chat-telemetry', () => ({
  emitNativeChatMessageSent: vi.fn()
}))

const scope = 'agent-session:reply'
const target = {
  id: 'reply-1',
  messageId: 'm-7',
  author: 'agent' as const,
  excerpt: 'Updated the three cards.\nThe Continue button is blue now.'
}

/** Commands the picker lists: `/ship` is the agent's own, handled by the agent rather than the chat;
 *  `/plan` is listed too, as a catalog that names the plan-mode skill does. */
const AGENT_COMMANDS = [{ name: 'compact' }, { name: 'ship' }, { name: 'plan' }]

const INTERACTION_MODE_SNAPSHOT = structuredAgentSessionOptionSnapshot({
  ...createStructuredAgentSessionOptionState('codex', null),
  interactionModeSupported: true
})

function fixture(
  accept: boolean | (() => Promise<boolean>),
  options: {
    interactionMode?: boolean
    setOption?: (id: string, value: string | boolean) => Promise<boolean>
  } = {}
) {
  const snapshot = options.interactionMode ? INTERACTION_MODE_SNAPSHOT : []
  const setOption = vi.fn(options.setOption ?? (async () => true))
  const transport: NativeChatStructuredComposerTransport = {
    capturePresentation: () => () => true,
    send: vi.fn(() => (typeof accept === 'function' ? accept() : accept)),
    dispatchCommand: vi.fn((text, onSent, cmdOptions) =>
      dispatchStructuredAgentSessionComposerCommand(
        text,
        {
          agent: 'codex',
          snapshot,
          invokeAction: async () => true,
          setOption
        },
        onSent,
        cmdOptions
      )
    ),
    optionsSurface: {
      getSnapshot: () => snapshot,
      setOption: vi.fn(),
      invokeAction: vi.fn(),
      subscribe: () => () => {}
    },
    optionSnapshot: snapshot,
    onError: vi.fn(),
    runtime: 'local',
    sessionId: 'reply',
    runtimeEnvironmentId: null
  }
  const hook = renderHook(() => {
    const draft = useNativeChatDraft(scope, () => false)
    return useNativeChatStructuredComposerSend({
      agent: 'codex',
      draftScopeKey: scope,
      imageAttachments: [],
      structuredTransport: transport,
      isComposing: () => false,
      classifySend: (text) => classifyNativeChatSend(text, AGENT_COMMANDS, null, '$'),
      clearSkillOrigin: vi.fn(),
      setDraft: draft.setDraft,
      setCaret: vi.fn()
    })
  })
  return {
    transport,
    setOption,
    send: (text: string, images: { id: string; path: string }[] = []) =>
      hook.result.current(text, images)
  }
}

describe('replying to a message from a structured chat', () => {
  beforeEach(async () => {
    localStorage.clear()
    resetNativeChatReplyTargetsForTests()
    clearNativeChatComposerDraftsForTests()
    setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
    await hydrateNativeChatComposerDrafts()
  })
  afterEach(() => {
    cleanup()
    clearNativeChatComposerDraftsForTests()
  })

  it('sends the quote once before the text and clears the reply when accepted', async () => {
    setNativeChatReplyTarget(scope, target)
    const { transport, send } = fixture(true)
    await act(async () => {
      await send('Why blue?')
    })
    expect(transport.send).toHaveBeenCalledWith(
      '> Replying to the earlier message from Codex:\n> Updated the three cards.\n> The Continue button is blue now.\n\nWhy blue?',
      [],
      // Read if the message comes back, so its reply returns only while nothing changed it.
      expect.objectContaining({ replyCustody: expect.any(Function) })
    )
    expect(readNativeChatReplyTarget(scope)).toBeNull()
  })

  it('keeps the reply when the send is refused', async () => {
    setNativeChatReplyTarget(scope, target)
    const { send } = fixture(false)
    await act(async () => {
      await send('Why blue?')
    })
    expect(readNativeChatReplyTarget(scope)?.id).toBe('reply-1')
  })

  it('keeps a newer reply picked while the send was in flight', async () => {
    setNativeChatReplyTarget(scope, target)
    const admission = Promise.withResolvers<boolean>()
    const { send } = fixture(() => admission.promise)
    let pending: Promise<boolean> | undefined
    act(() => {
      pending = send('Why blue?')
    })
    setNativeChatReplyTarget(scope, { ...target, id: 'reply-2', messageId: 'm-9' })
    await act(async () => {
      admission.resolve(true)
      await pending
    })
    expect(readNativeChatReplyTarget(scope)?.id).toBe('reply-2')
  })

  it('brings the reply back when a pending send is refused or fails', async () => {
    for (const outcome of ['refused', 'failed'] as const) {
      setNativeChatReplyTarget(scope, target)
      const admission = Promise.withResolvers<boolean>()
      const { send } = fixture(() => admission.promise)
      let pending: Promise<boolean> | undefined
      // The hand-off waits on the command check; flushing it lets the pending send take the reply.
      await act(async () => {
        pending = send('Why blue?')
      })
      expect(readNativeChatReplyTarget(scope)).toBeNull()
      await act(async () => {
        if (outcome === 'refused') {
          admission.resolve(false)
        } else {
          admission.reject(new Error('write failed'))
        }
        await pending
      })
      expect(readNativeChatReplyTarget(scope)?.id).toBe('reply-1')
      cleanup()
    }
  })

  it('keeps a reply picked during a pending send that is then refused', async () => {
    setNativeChatReplyTarget(scope, target)
    const admission = Promise.withResolvers<boolean>()
    const { send } = fixture(() => admission.promise)
    let pending: Promise<boolean> | undefined
    act(() => {
      pending = send('Why blue?')
    })
    setNativeChatReplyTarget(scope, { ...target, id: 'reply-2', messageId: 'm-9' })
    await act(async () => {
      admission.resolve(false)
      await pending
    })
    expect(readNativeChatReplyTarget(scope)?.id).toBe('reply-2')
  })

  it('does not bring a reply back after its chat was deleted or a newer reply was cancelled', async () => {
    for (const decide of [
      () => deleteNativeChatComposerDraft(scope),
      () => {
        setNativeChatReplyTarget(scope, { ...target, id: 'reply-2' })
        cancelNativeChatReplyTarget(scope)
      }
    ]) {
      setNativeChatReplyTarget(scope, target)
      const admission = Promise.withResolvers<boolean>()
      const { send } = fixture(() => admission.promise)
      let pending: Promise<boolean> | undefined
      await act(async () => {
        pending = send('Why blue?')
      })
      decide()
      await act(async () => {
        admission.resolve(false)
        await pending
      })
      expect(readNativeChatReplyTarget(scope)).toBeNull()
      cleanup()
    }
  })

  it('never quotes a command and leaves the reply for the next message', async () => {
    setNativeChatReplyTarget(scope, target)
    const { transport, send } = fixture(true)
    await act(async () => {
      await send('/compact')
    })
    expect(transport.send).not.toHaveBeenCalled()
    expect(readNativeChatReplyTarget(scope)?.id).toBe('reply-1')
  })

  it('sends an agent’s own command as typed and leaves the reply for the next message', async () => {
    setNativeChatReplyTarget(scope, target)
    const { transport, send } = fixture(true)
    await act(async () => {
      await send('/ship')
    })
    expect(vi.mocked(transport.send).mock.calls.map((call) => call[0])).toEqual(['/ship'])
    expect(readNativeChatReplyTarget(scope)?.id).toBe('reply-1')
  })

  const quoted = (words: string) =>
    withNativeChatReplyContext(words, { author: 'agent', excerpt: target.excerpt }, 'Codex')

  it.each(['/src/app.ts has the bug', '$HOME is unset'])(
    'quotes words that only start like a command (%s) and clears the reply when accepted',
    async (words) => {
      setNativeChatReplyTarget(scope, target)
      const { transport, send } = fixture(true)
      await act(async () => {
        await send(words)
      })
      expect(vi.mocked(transport.send).mock.calls.map((call) => call[0])).toEqual([quoted(words)])
      expect(readNativeChatReplyTarget(scope)).toBeNull()
    }
  )

  it('with an image, quotes such words and still sends a listed command as typed', async () => {
    const image = [{ id: 'img-1', path: '/tmp/shot.png' }]
    setNativeChatReplyTarget(scope, target)
    const first = fixture(true)
    await act(async () => {
      await first.send('/ship', image)
    })
    expect(vi.mocked(first.transport.send).mock.calls.map((call) => call[0])).toEqual(['/ship'])
    expect(readNativeChatReplyTarget(scope)?.id).toBe('reply-1')
    cleanup()
    const second = fixture(true)
    await act(async () => {
      await second.send('/src/app.ts has the bug', image)
    })
    expect(vi.mocked(second.transport.send).mock.calls.map((call) => call[0])).toEqual([
      quoted('/src/app.ts has the bug')
    ])
    expect(readNativeChatReplyTarget(scope)).toBeNull()
  })

  it('a restored draft holding the picked plan-mode skill goes as that skill, keeping the reply', async () => {
    setNativeChatReplyTarget(scope, target)
    // The draft as a hand-back or reload restores it: the skill chip, with no picker origin left.
    updateNativeChatComposerDraft(
      scope,
      {
        text: '/plan',
        document: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [
                {
                  type: 'nativeChatSkill',
                  attrs: { token: '/plan', path: '/skills/plan/SKILL.md' }
                }
              ]
            }
          ]
        }
      },
      'immediate'
    )
    const { transport, send } = fixture(true)
    await act(async () => {
      await send('/plan')
    })
    expect(vi.mocked(transport.send).mock.calls.map((call) => call[0])).toEqual(['/plan'])
    expect(readNativeChatReplyTarget(scope)?.id).toBe('reply-1')
  })

  it('/plan <prompt> switches to plan mode first, quotes the stripped prompt, allows attachments, and leaves /plan /ship unquoted', async () => {
    const image = [{ id: 'img-1', path: '/tmp/shot.png' }]
    setNativeChatReplyTarget(scope, target)
    const first = fixture(true, { interactionMode: true })
    await act(async () => {
      expect(await first.send('/plan why blue?', image)).toBe(true)
    })
    expect(first.setOption).toHaveBeenCalledWith('interactionMode', 'plan', {
      requireConfirmed: true
    })
    expect(vi.mocked(first.transport.send).mock.calls[0]?.slice(0, 2)).toEqual([
      quoted('why blue?'),
      image
    ])
    expect(readNativeChatReplyTarget(scope)).toBeNull()
    cleanup()

    setNativeChatReplyTarget(scope, target)
    const second = fixture(true, { interactionMode: true })
    await act(async () => {
      expect(await second.send('/plan /ship')).toBe(true)
    })
    expect(second.setOption).toHaveBeenCalledWith('interactionMode', 'plan', {
      requireConfirmed: true
    })
    expect(vi.mocked(second.transport.send).mock.calls.map((call) => call[0])).toEqual(['/ship'])
    expect(readNativeChatReplyTarget(scope)?.id).toBe('reply-1')
  })

  it('/plan <prompt> aborts without sending and keeps the reply when switching to plan mode is refused', async () => {
    setNativeChatReplyTarget(scope, target)
    const { setOption, transport, send } = fixture(true, {
      interactionMode: true,
      setOption: async () => false
    })
    await act(async () => {
      expect(await send('/plan why blue?')).toBe(false)
    })
    expect(setOption).toHaveBeenCalledWith('interactionMode', 'plan', { requireConfirmed: true })
    expect(transport.send).not.toHaveBeenCalled()
    expect(readNativeChatReplyTarget(scope)?.id).toBe('reply-1')
  })

  it('a picked /plan skill chip followed by prompt text sends verbatim with its skill ref and does not switch mode', async () => {
    setNativeChatReplyTarget(scope, target)
    updateNativeChatComposerDraft(
      scope,
      {
        text: '/plan why blue?',
        document: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [
                {
                  type: 'nativeChatSkill',
                  attrs: { token: '/plan', path: '/skills/plan/SKILL.md' }
                },
                { type: 'text', text: ' why blue?' }
              ]
            }
          ]
        }
      },
      'immediate'
    )
    const { setOption, transport, send } = fixture(true, { interactionMode: true })
    await act(async () => {
      expect(await send('/plan why blue?')).toBe(true)
    })
    expect(setOption).not.toHaveBeenCalled()
    expect(vi.mocked(transport.send).mock.calls[0]).toEqual([
      '/plan why blue?',
      [],
      { skills: [{ name: 'plan', path: '/skills/plan/SKILL.md' }] }
    ])
    expect(readNativeChatReplyTarget(scope)?.id).toBe('reply-1')
  })
})

const runtimeSend = vi.hoisted(() => ({
  sendNativeChatMessage: vi.fn(
    (
      _ptyId?: string,
      _text?: string,
      _options?: {
        onDeliverySettled?: (acknowledged: boolean) => void
        onWriteRejected?: () => void
      }
    ) => ({})
  ),
  sendNativeChatTypedCommand: vi.fn(() => ({})),
  sendWithImages: vi.fn((): { outcome?: Promise<'not-submitted' | 'submitted'> } => ({}))
}))
vi.mock('../../session/terminal/send/native-chat-runtime-image-send', () => ({
  sendNativeChatMessageWithImageAttachments: runtimeSend.sendWithImages
}))
vi.mock('../../session/terminal/send/native-chat-runtime-send', async (load) => ({
  ...(await load<object>()),
  sendNativeChatMessage: runtimeSend.sendNativeChatMessage,
  sendNativeChatTypedCommand: runtimeSend.sendNativeChatTypedCommand
}))

describe('replying to a message from a terminal chat', () => {
  const ptyScope = 'pane:reply'
  beforeEach(async () => {
    localStorage.clear()
    resetNativeChatReplyTargetsForTests()
    clearNativeChatComposerDraftsForTests()
    setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
    await hydrateNativeChatComposerDrafts()
    runtimeSend.sendNativeChatMessage.mockClear()
    runtimeSend.sendNativeChatTypedCommand.mockClear()
    runtimeSend.sendWithImages.mockClear()
  })
  afterEach(() => cleanup())

  function ptySend(
    draft: string,
    classification: 'chat' | 'command' | 'unknown-token' = 'chat',
    imagePaths: string[] = [],
    inputLine = '',
    onOptimisticSend?: () => string | undefined
  ) {
    const hook = renderHook(() =>
      useNativeChatPtyComposerSend({
        agent: 'codex',
        draft,
        draftScopeKey: ptyScope,
        imageAttachments: imagePaths.map((path) => ({ path })),
        disabled: false,
        isDispatchingSessionOption: false,
        launchDraftResolved: true,
        resolveTarget: (): NativeChatResolvedTarget => ({ ptyId: 'pty-1' }),
        readTerminalDraft: () => inputLine,
        onOptimisticSend,
        classifySend: () => classification,
        sessionOptionsSurface: null,
        terminalTabId: 'tab-1',
        trackPendingSend: vi.fn(),
        setDraft: vi.fn(),
        setCaret: vi.fn(),
        clearSkillOrigin: vi.fn(),
        clearImageAttachments: vi.fn(),
        setNotice: vi.fn()
      })
    )
    return hook.result.current
  }

  it('quotes once, clears the reply, and a retry resends its own text without the newer reply', () => {
    setNativeChatReplyTarget(ptyScope, target)
    const send = ptySend('Why blue?')
    act(() => {
      send()
    })
    const quoted =
      '> Replying to the earlier message from Codex:\n> Updated the three cards.\n> The Continue button is blue now.\n\nWhy blue?'
    expect(runtimeSend.sendNativeChatMessage).toHaveBeenLastCalledWith(
      'pty-1',
      quoted,
      expect.anything()
    )
    expect(readNativeChatReplyTarget(ptyScope)).toBeNull()
    setNativeChatReplyTarget(ptyScope, { ...target, id: 'reply-2', author: 'user' })
    act(() => {
      send({ text: quoted })
    })
    expect(runtimeSend.sendNativeChatMessage).toHaveBeenLastCalledWith(
      'pty-1',
      quoted,
      expect.anything()
    )
    expect(readNativeChatReplyTarget(ptyScope)?.id).toBe('reply-2')
  })

  it('quotes an unknown slash token sent with an image, and gets the reply back if the write is rejected', async () => {
    setNativeChatReplyTarget(ptyScope, target)
    let settle: (outcome: 'not-submitted') => void = () => {}
    runtimeSend.sendWithImages.mockReturnValueOnce({
      outcome: new Promise((resolve) => {
        settle = resolve
      })
    })
    const send = ptySend('/Users/me/shot.png looks off', 'unknown-token', ['/tmp/shot.png'])
    act(() => {
      send()
    })
    expect(runtimeSend.sendWithImages).toHaveBeenCalledWith(
      'codex',
      'pty-1',
      '> Replying to the earlier message from Codex:\n> Updated the three cards.\n> The Continue button is blue now.\n\n/Users/me/shot.png looks off',
      ['/tmp/shot.png'],
      expect.anything()
    )
    expect(readNativeChatReplyTarget(ptyScope)).toBeNull()
    await act(async () => settle('not-submitted'))
    expect(readNativeChatReplyTarget(ptyScope)?.id).toBe('reply-1')
  })

  it('a terminal reply shown as not sent comes back for Edit with its quote, naming no message', async () => {
    setNativeChatReplyTarget(ptyScope, target)
    let settle: (outcome: 'not-submitted') => void = () => {}
    runtimeSend.sendWithImages.mockReturnValueOnce({
      outcome: new Promise((resolve) => {
        settle = resolve
      })
    })
    // The message shows in the chat, so a rejected write comes back as "not sent → Edit".
    const send = ptySend('Why is it blue?', 'chat', ['/tmp/shot.png'], '', () => 'pending-1')
    act(() => {
      send()
    })
    await act(async () => settle('not-submitted'))
    expect(readNativeChatReplyTarget(ptyScope)).toBeNull()
    const sent = withNativeChatReplyContext('Why is it blue?', target, 'Codex')
    expect(nativeChatReplyTargetFromSentText(sent).target).toMatchObject({
      messageId: '',
      excerpt: target.excerpt
    })
  })

  it('types a command as-is, with or without an image, and keeps the reply', () => {
    setNativeChatReplyTarget(ptyScope, target)
    const command = ptySend('/compact', 'command')
    act(() => {
      command()
    })
    expect(runtimeSend.sendNativeChatTypedCommand).toHaveBeenCalledWith(
      'pty-1',
      '/compact',
      expect.anything()
    )
    const commandWithImage = ptySend('/review', 'command', ['/tmp/shot.png'])
    act(() => {
      commandWithImage()
    })
    expect(runtimeSend.sendWithImages).toHaveBeenCalledWith(
      'codex',
      'pty-1',
      '/review',
      ['/tmp/shot.png'],
      expect.anything()
    )
    expect(readNativeChatReplyTarget(ptyScope)?.id).toBe('reply-1')
  })
})

describe('sent replies keep no record of the message they answered', () => {
  beforeEach(async () => {
    localStorage.clear()
    resetNativeChatReplyTargetsForTests()
    clearNativeChatComposerDraftsForTests()
    setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
    await hydrateNativeChatComposerDrafts()
  })
  afterEach(() => {
    cleanup()
    clearNativeChatComposerDraftsForTests()
  })

  const storedKeys = (): string[] =>
    Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index) ?? '')

  it('an accepted structured send stores nothing about replies, and its words come back naming no message', async () => {
    setNativeChatReplyTarget(scope, target)
    const { transport, send } = fixture(true)
    await act(async () => {
      await send('Why blue? ')
    })
    const sent = vi.mocked(transport.send).mock.calls[0]![0]
    expect(storedKeys().filter((key) => key.startsWith('orca.nativeChat.reply'))).toEqual([])
    expect(nativeChatReplyTargetFromSentText(sent).target).toMatchObject({
      messageId: '',
      excerpt: target.excerpt
    })
  })

  it('a terminal send that is not sent keeps its reply and stores nothing about it', () => {
    setNativeChatReplyTarget('pane:unsent', {
      ...target,
      messageId: 'm-original'
    })
    const { result } = renderHook(() =>
      useNativeChatPtyComposerSend({
        agent: 'codex',
        draft: 'Why blue?',
        draftScopeKey: 'pane:unsent',
        imageAttachments: [],
        disabled: false,
        isDispatchingSessionOption: false,
        launchDraftResolved: true,
        resolveTarget: (): NativeChatResolvedTarget => ({ ptyId: 'pty-1' }),
        // An input line too tall to clear: the send stops with "Message not sent".
        readTerminalDraft: () => 'line\n'.repeat(400),
        classifySend: () => 'chat',
        sessionOptionsSurface: null,
        terminalTabId: 'tab-1',
        trackPendingSend: vi.fn(),
        setDraft: vi.fn(),
        setCaret: vi.fn(),
        clearSkillOrigin: vi.fn(),
        clearImageAttachments: vi.fn(),
        setNotice: vi.fn()
      })
    )
    act(() => {
      result.current()
    })
    expect(readNativeChatReplyTarget('pane:unsent')?.messageId).toBe('m-original')
    expect(storedKeys().filter((key) => key.startsWith('orca.nativeChat.reply'))).toEqual([])
  })

  it('reconciles original annotation revisions when a failed PTY send succeeds on retry without consuming newer annotations', () => {
    const scope = 'pty-retry-annotations'
    const store = getNativeChatAnnotationsStore(scope)
    const first = store.add(
      { messageId: 'reply-1', quote: 'First quote', startOffset: 0 },
      'First comment'
    )
    if (!first) {
      throw new Error('Missing note')
    }
    let nextPending = 0
    const { result } = renderHook(() =>
      useNativeChatPtyComposerSend({
        agent: 'codex',
        draft: 'Check this',
        annotationScopeKey: scope,
        draftScopeKey: 'pane:pty-retry-annotations',
        imageAttachments: [],
        disabled: false,
        isDispatchingSessionOption: false,
        launchDraftResolved: true,
        resolveTarget: (): NativeChatResolvedTarget => ({ ptyId: 'pty-1' }),
        onOptimisticSend: () => `pending-${++nextPending}`,
        classifySend: () => 'chat',
        sessionOptionsSurface: null,
        terminalTabId: 'tab-1',
        trackPendingSend: vi.fn(),
        setDraft: vi.fn(),
        setCaret: vi.fn(),
        clearSkillOrigin: vi.fn(),
        clearImageAttachments: vi.fn(),
        setNotice: vi.fn()
      })
    )
    act(() => {
      result.current()
    })
    const firstCall = runtimeSend.sendNativeChatMessage.mock.calls.at(-1)
    const sentText = firstCall?.[1]
    const firstOptions = firstCall?.[2]
    expect(sentText).toBe('Check this\n\n> First quote\n\nFirst comment')
    if (typeof sentText !== 'string') {
      throw new Error('Missing sent text')
    }

    // Initial PTY write fails: annotation remains in tray.
    act(() => {
      firstOptions?.onDeliverySettled?.(false)
    })
    expect(store.getSnapshot().notes).toEqual([first])

    // Add a newer annotation before retrying the failed message.
    const newer = store.add(
      { messageId: 'reply-2', quote: 'Second quote', startOffset: 0 },
      'Second comment'
    )
    if (!newer) {
      throw new Error('Missing newer note')
    }

    // Retry resends the original formatted text and does not re-read newer annotations.
    act(() => {
      result.current({ text: sentText, pendingId: 'pending-1' })
    })
    const retryCall = runtimeSend.sendNativeChatMessage.mock.calls.at(-1)
    expect(retryCall?.[1]).toBe(sentText)
    const retryOptions = retryCall?.[2]
    expect(retryOptions?.onDeliverySettled).toBeTypeOf('function')

    // Once retry succeeds, original revision is consumed and newer annotation stays in tray.
    act(() => {
      retryOptions?.onDeliverySettled?.(true)
    })
    expect(store.getSnapshot().notes).toEqual([newer])
  })

  it('restores original editable text without duplicating retained annotations when editing a failed PTY send', () => {
    const scope = 'pty-edit-failed-annotations'
    const paneKey = 'pane:pty-edit-failed-annotations'
    const store = getNativeChatAnnotationsStore(scope)
    const first = store.add(
      { messageId: 'reply-1', quote: 'First quote', startOffset: 0 },
      'First comment'
    )
    if (!first) {
      throw new Error('Missing note')
    }
    const delivery = renderHook(() =>
      useNativeChatPendingDelivery({
        paneKey,
        agent: 'claude',
        session: { messages: [] }
      })
    )
    const composer = renderHook(() =>
      useNativeChatPtyComposerSend({
        agent: 'claude',
        draft: 'Check this',
        annotationScopeKey: scope,
        draftScopeKey: paneKey,
        imageAttachments: [],
        disabled: false,
        isDispatchingSessionOption: false,
        launchDraftResolved: true,
        resolveTarget: (): NativeChatResolvedTarget => ({ ptyId: 'pty-1' }),
        onOptimisticSend: (text, imagePaths, recovery) =>
          delivery.result.current.record(text, imagePaths, recovery),
        optimisticSendOutcome: {
          reject: (id) => delivery.result.current.reject(id),
          holdUnconfirmed: (id) => delivery.result.current.holdUnconfirmed(id)
        },
        classifySend: () => 'chat',
        sessionOptionsSurface: null,
        terminalTabId: 'tab-1',
        trackPendingSend: vi.fn(),
        setDraft: vi.fn(),
        setCaret: vi.fn(),
        clearSkillOrigin: vi.fn(),
        clearImageAttachments: vi.fn(),
        setNotice: vi.fn()
      })
    )
    act(() => {
      composer.result.current()
    })
    const firstCall = runtimeSend.sendNativeChatMessage.mock.calls.at(-1)
    const firstOptions = firstCall?.[2]
    expect(firstCall?.[1]).toBe('Check this\n\n> First quote\n\nFirst comment')

    // Reject the PTY send so the failed notice appears with Edit.
    act(() => {
      firstOptions?.onWriteRejected?.()
      firstOptions?.onDeliverySettled?.(false)
    })
    const pendingEntry = delivery.result.current.pending[0]
    expect(pendingEntry).toBeDefined()

    // Update the annotation to a newer revision before clicking Edit.
    expect(store.update(first.id, 'Updated comment')).toBe(true)

    const notice = delivery.result.current.notices.get(`pending:${pendingEntry!.id}`)
    expect(notice?.onEdit).toBeTypeOf('function')
    act(() => {
      notice?.onEdit?.()
    })

    // Composer receives only the original editable text, and the newer annotation revision is preserved.
    expect(readNativeChatComposerDraft(paneKey).text).toBe('Check this')
    expect(store.getSnapshot().notes.map((note) => note.comment)).toEqual(['Updated comment'])
    // Retry record is discarded after Edit.
    expect(restoreNativeChatPtyAnnotationMessage(pendingEntry!.id, pendingEntry!.text)).toBe(
      pendingEntry!.text
    )
    // Next normal send formats the retained annotation once (not duplicated).
    expect(
      prepareNativeChatAnnotatedMessage(scope, readNativeChatComposerDraft(paneKey).text).text
    ).toBe('Check this\n\n> First quote\n\nUpdated comment')
    delivery.unmount()
    composer.unmount()
  })

  it('refuses structured composer dispatch when annotation delivery receipt storage is full', async () => {
    const scope = 'structured-reserve-full'
    const store = getNativeChatAnnotationsStore(scope)
    store.add({ messageId: 'reply-1', quote: 'Quoted text', startOffset: 0 }, 'Needs receipt')
    const write = localStorage.setItem.bind(localStorage)
    const blocked = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key.includes(':delivery:')) {
        throw new Error('Receipt storage full')
      }
      write(key, value)
    })
    try {
      const annotated = prepareNativeChatAnnotatedMessage(scope, 'Draft')
      const baseTransport = fixture(true).transport
      const transport: NativeChatStructuredComposerTransport = {
        ...baseTransport,
        sessionId: 'sess-full',
        send: vi.fn((_text, _attachments, request) => {
          if (request?.onCreated?.('msg-full') === false) {
            return false
          }
          return true
        })
      }
      const callbacks = structuredDeliveryCallbacks(annotated, undefined, transport)
      const result = await dispatchNativeChatStructuredComposerText(
        transport,
        annotated.text,
        [],
        [],
        callbacks
      )
      expect(result.accepted).toBe(false)
      expect(result.error).toBe('Receipt storage full')
      expect(store.getSnapshot().notes).toHaveLength(1)
      expect(store.getSnapshot().persistenceError).toBe('Receipt storage full')
    } finally {
      blocked.mockRestore()
    }
  })
})
