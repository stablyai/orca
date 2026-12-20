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
import type { NativeChatResolvedTarget } from './native-chat-composer-target'
import {
  cancelNativeChatReplyTarget,
  createNativeChatReplyTarget,
  nativeChatReplyTargetFromSentText,
  readNativeChatReplyTarget,
  resetNativeChatReplyTargetsForTests,
  setNativeChatReplyTarget,
  type NativeChatReplyTarget
} from '../reply/native-chat-reply-target'
import {
  clearedAutomationResultIds,
  createAutomationResultClearanceLedger
} from '../../../../../../shared/bots/bot-automation-result-marks'
import { automationResultNoteBody } from '../../../../../../shared/bots/bot-automation-result-note'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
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

/** The journal as the host holds it: the unread automation note, then a /clear divider only
 *  once the host commits the clear. A refused /clear lands no divider. */
const automationJournal = (cleared: boolean, read?: boolean): AgentJournalRenderItem[] => [
  {
    itemId: 'automation-1',
    sequence: 1,
    revision: 1,
    observedAt: 1,
    body: automationResultNoteBody({
      automationId: 'automation-a',
      automationName: 'Weekly digest',
      botName: 'Sage',
      runId: 'run-1',
      trigger: 'schedule',
      outcome: 'finished',
      result: 'Digest ready.',
      at: 1,
      ...(read ? { readWith: 'msg-1' } : {})
    })
  },
  ...(cleared
    ? [
        {
          itemId: 'clear-1',
          sequence: 2,
          revision: 1,
          observedAt: 2,
          body: {
            kind: 'status' as const,
            text: 'Cleared',
            contextClear: { operationId: 'clear-1', afterFence: 0, clearedAt: 2 }
          }
        } satisfies AgentJournalRenderItem
      ]
    : [])
]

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
    automationResultReplyCleared?: (target: NativeChatReplyTarget) => boolean
  } = {}
) {
  const snapshot = options.interactionMode ? INTERACTION_MODE_SNAPSHOT : []
  const setOption = vi.fn(options.setOption ?? (async () => true))
  const transport: NativeChatStructuredComposerTransport = {
    capturePresentation: () => () => true,
    ...(options.automationResultReplyCleared
      ? { automationCleared: options.automationResultReplyCleared }
      : null),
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

  it('sends no staged automation quote once a committed /clear leaves its result unread', async () => {
    // Staged while eligible: no divider yet, so the result is not cleared.
    let journal = automationJournal(false)
    setNativeChatReplyTarget(
      scope,
      createNativeChatReplyTarget({
        messageId: 'automation-1',
        author: 'agent',
        text: 'Digest ready.',
        automationResult: true
      })
    )
    expect(readNativeChatReplyTarget(scope)?.automationResult).toBe(true)
    // The /clear commits: its divider lands after the unread note.
    journal = automationJournal(true)
    const { transport, send } = fixture(true, {
      automationResultReplyCleared: (target) =>
        clearedAutomationResultIds(journal).has(target.messageId)
    })
    await act(async () => {
      await send('Why blue?')
    })
    // The ordinary words go alone; the excerpt never rides as user text into the new context.
    expect(vi.mocked(transport.send).mock.calls.map((call) => call[0])).toEqual(['Why blue?'])
    expect(readNativeChatReplyTarget(scope)).toBeNull()
  })

  it('still sends a staged automation quote when /clear is refused and its result stays eligible', async () => {
    const journal = automationJournal(false)
    setNativeChatReplyTarget(
      scope,
      createNativeChatReplyTarget({
        messageId: 'automation-1',
        author: 'agent',
        text: 'Digest ready.',
        automationResult: true
      })
    )
    const { transport, send } = fixture(true, {
      automationResultReplyCleared: (target) =>
        clearedAutomationResultIds(journal).has(target.messageId)
    })
    await act(async () => {
      await send('Why blue?')
    })
    expect(vi.mocked(transport.send).mock.calls.map((call) => call[0])).toEqual([
      '> Replying to the earlier message from Codex:\n> Digest ready.\n\nWhy blue?'
    ])
    expect(readNativeChatReplyTarget(scope)).toBeNull()
  })

  it('sends no staged automation quote after its source trimmed out of the retained tail', async () => {
    // Retained evidence folds the note while it is still shown, then the tail window moves past it.
    const ledger = createAutomationResultClearanceLedger()
    ledger.observe(automationJournal(false))
    setNativeChatReplyTarget(
      scope,
      createNativeChatReplyTarget({
        messageId: 'automation-1',
        author: 'agent',
        text: 'Digest ready.',
        automationResult: true
      })
    )
    const trimmed = automationJournal(true).slice(1)
    expect(clearedAutomationResultIds(trimmed).has('automation-1')).toBe(false)
    ledger.observe(trimmed)
    const { transport, send } = fixture(true, {
      automationResultReplyCleared: (target) => ledger.isCleared(target.messageId)
    })
    await act(async () => {
      await send('Why blue?')
    })
    expect(vi.mocked(transport.send).mock.calls.map((call) => call[0])).toEqual(['Why blue?'])
    expect(readNativeChatReplyTarget(scope)).toBeNull()
  })

  it('sends no quote staged on a note evicted from the ledger before staging', async () => {
    // More automation notes than the ledger retains: automation-1 evicts as the oldest.
    const crowded: AgentJournalRenderItem[] = [
      ...automationJournal(false),
      ...Array.from({ length: 70 }, (_, index) => ({
        itemId: `automation-${index + 2}`,
        sequence: index + 2,
        revision: 1,
        observedAt: index + 2,
        body: automationResultNoteBody({
          automationId: 'automation-a',
          automationName: 'Weekly digest',
          botName: 'Sage',
          runId: `run-${index + 2}`,
          trigger: 'schedule',
          outcome: 'finished',
          result: 'Later digest.',
          at: index + 2
        })
      }))
    ]
    const ledger = createAutomationResultClearanceLedger()
    ledger.observe(crowded)
    expect(ledger.evidenceOf('automation-1')).toBeUndefined()
    // The owner recorded the note's evidence on the reply itself from the items at staging.
    setNativeChatReplyTarget(scope, {
      ...createNativeChatReplyTarget({
        messageId: 'automation-1',
        author: 'agent',
        text: 'Digest ready.',
        automationResult: true
      }),
      automationEvidence: { sequence: 1, read: false, epoch: 'epoch-1' }
    })
    // The committed /clear lands; the source is outside the live tail.
    ledger.observe(automationJournal(true).slice(1))
    const { transport, send } = fixture(true, {
      automationResultReplyCleared: (target) =>
        ledger.isCleared(target.messageId) ||
        (target.automationEvidence !== undefined &&
          !target.automationEvidence.read &&
          target.automationEvidence.sequence < ledger.floorSequence())
    })
    await act(async () => {
      await send('Why blue?')
    })
    expect(vi.mocked(transport.send).mock.calls.map((call) => call[0])).toEqual(['Why blue?'])
    expect(readNativeChatReplyTarget(scope)).toBeNull()
  })

  it('still sends a staged automation quote for a read result after a committed /clear', async () => {
    const ledger = createAutomationResultClearanceLedger()
    ledger.observe(automationJournal(true, true))
    setNativeChatReplyTarget(
      scope,
      createNativeChatReplyTarget({
        messageId: 'automation-1',
        author: 'agent',
        text: 'Digest ready.',
        automationResult: true
      })
    )
    const { transport, send } = fixture(true, {
      automationResultReplyCleared: (target) => ledger.isCleared(target.messageId)
    })
    await act(async () => {
      await send('Why blue?')
    })
    expect(vi.mocked(transport.send).mock.calls.map((call) => call[0])).toEqual([
      '> Replying to the earlier message from Codex:\n> Digest ready.\n\nWhy blue?'
    ])
    expect(readNativeChatReplyTarget(scope)).toBeNull()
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
  sendNativeChatMessage: vi.fn(() => ({})),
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
})
