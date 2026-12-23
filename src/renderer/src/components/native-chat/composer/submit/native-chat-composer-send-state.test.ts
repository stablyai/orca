import { describe, expect, it, vi } from 'vitest'
import { SkillRefLimitError } from '../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { nativeChatComposerSendState } from './native-chat-composer-send-state'
import { dispatchNativeChatStructuredComposerText } from './native-chat-structured-composer-dispatch'
import type { NativeChatStructuredComposerTransport } from './native-chat-structured-composer-transport'

function baseInput(overrides: Partial<Parameters<typeof nativeChatComposerSendState>[0]> = {}) {
  return {
    agent: 'codex' as const,
    draft: 'hello',
    messageDelivery: true,
    imageAttachments: [],
    pastedTextSaving: false,
    disabled: false,
    structuredTransport: {
      sendOut: false,
      sendBlockedReason: undefined,
      threadGoal: undefined,
      sendFollowUp: undefined,
      steerInterrupts: false,
      optionSnapshot: [],
      mcpPanel: undefined,
      promptSuggestion: { id: 's-1', text: 'Try asking…' }
    },
    editSession: undefined,
    isWorking: false,
    canStop: false,
    ...overrides
  }
}

describe('nativeChatComposerSendState', () => {
  it('keeps Send enabled while another send is in flight, while suppressing promptSuggestion', () => {
    const withDraft = nativeChatComposerSendState(
      baseInput({
        draft: 'second message',
        structuredTransport: { ...baseInput().structuredTransport, sendOut: true }
      })
    )
    expect(withDraft.sendButtonDisabled).toBe(false)
    expect(withDraft.sendBlockedReason).toBeNull()

    const empty = nativeChatComposerSendState(
      baseInput({
        draft: '',
        structuredTransport: { ...baseInput().structuredTransport, sendOut: true }
      })
    )
    expect(empty.sendButtonDisabled).toBe(true)
    expect(empty.sendBlockedReason).toBeNull()
    expect(empty.promptSuggestion).toBeUndefined()
  })

  it('populates sendBlockedReason for pastedTextSaving, mentionHold, and host holds', () => {
    const pasting = nativeChatComposerSendState(baseInput({ pastedTextSaving: true }))
    expect(pasting.sendButtonDisabled).toBe(true)
    expect(pasting.sendBlockedReason).toBe('Saving pasted text…')

    const mentionChecking = nativeChatComposerSendState(baseInput({ mentionHold: true }))
    expect(mentionChecking.sendButtonDisabled).toBe(true)
    expect(mentionChecking.sendBlockedReason).toBe("Checking the bot's chat…")

    const mentionUnavailable = nativeChatComposerSendState(
      baseInput({ mentionHold: true, mentionHoldReason: 'This chat is closed' })
    )
    expect(mentionUnavailable.sendButtonDisabled).toBe(true)
    expect(mentionUnavailable.sendBlockedReason).toBe('This chat is closed')

    const clearing = nativeChatComposerSendState(
      baseInput({
        structuredTransport: {
          ...baseInput().structuredTransport,
          sendBlockedReason: 'Clearing this chat…'
        }
      })
    )
    expect(clearing.sendButtonDisabled).toBe(true)
    expect(clearing.sendBlockedReason).toBe('Clearing this chat…')
  })

  it('enables chordSteersHead while working in either follow-up mode, but not when no choice is offered', () => {
    const queueMode = nativeChatComposerSendState(
      baseInput({
        draft: '',
        isWorking: true,
        structuredTransport: {
          ...baseInput().structuredTransport,
          sendFollowUp: { action: 'queue', offersChoice: true }
        }
      })
    )
    expect(queueMode.alternateSend).toBe('steer')
    expect(queueMode.chordSteersHead).toBe(true)

    const steerMode = nativeChatComposerSendState(
      baseInput({
        draft: '',
        isWorking: true,
        structuredTransport: {
          ...baseInput().structuredTransport,
          sendFollowUp: { action: 'steer', offersChoice: true }
        }
      })
    )
    expect(steerMode.alternateSend).toBe('queue')
    expect(steerMode.chordSteersHead).toBe(true)

    const noChoice = nativeChatComposerSendState(
      baseInput({
        draft: '',
        isWorking: true,
        structuredTransport: {
          ...baseInput().structuredTransport,
          sendFollowUp: { action: 'steer', offersChoice: false }
        }
      })
    )
    expect(noChoice.alternateSend).toBeUndefined()
    expect(noChoice.chordSteersHead).toBe(false)
  })
})

describe('dispatchNativeChatStructuredComposerText', () => {
  it('never drops Enter silently when transport.send refuses', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch reads only dispatchCommand, send, and sendBlockedReason.
    const heldTransport = {
      dispatchCommand: vi.fn(async () => ({ handled: false, accepted: false, error: null })),
      send: vi.fn(() => false),
      sendBlockedReason: 'Clearing this chat…'
    } as unknown as NativeChatStructuredComposerTransport

    const withReason = await dispatchNativeChatStructuredComposerText(heldTransport, 'hello')
    expect(withReason).toEqual({
      accepted: false,
      error: 'Clearing this chat…',
      revealsTranscript: false
    })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch reads only dispatchCommand, send, and sendBlockedReason.
    const fallbackTransport = {
      dispatchCommand: vi.fn(async () => ({ handled: false, accepted: false, error: null })),
      send: vi.fn(() => false)
    } as unknown as NativeChatStructuredComposerTransport

    const withFallback = await dispatchNativeChatStructuredComposerText(fallbackTransport, 'hello')
    expect(withFallback.accepted).toBe(false)
    expect(withFallback.error).toBe("Can't send right now — wait for the current action to finish")

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch reads only dispatchCommand, send, and sessionPendingNotice.
    const startingTransport = {
      dispatchCommand: vi.fn(async () => ({ handled: false, accepted: false, error: null })),
      send: vi.fn(() => false),
      sessionPending: true,
      sessionPendingNotice:
        'Codex chat is still opening. Wait for it to open, then attach the files again.'
    } as unknown as NativeChatStructuredComposerTransport

    const withStartingNotice = await dispatchNativeChatStructuredComposerText(
      startingTransport,
      'hello',
      [],
      [{ name: 'review', path: '/skills/review/SKILL.md' }]
    )
    expect(withStartingNotice).toEqual({
      accepted: false,
      error: 'Codex chat is still opening. Wait for it to open, then attach the files again.',
      revealsTranscript: false
    })
  })

  it('switches interaction mode before sending and aborts without sending if mode switch fails or message is oversized', async () => {
    const makeTransport = (
      overrides: Partial<Pick<NativeChatStructuredComposerTransport, 'dispatchCommand' | 'send'>>
    ) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch reads only dispatchCommand and send here.
      ({
        dispatchCommand: vi.fn(async () => ({ handled: true, accepted: true, error: null })),
        send: vi.fn(() => true),
        ...overrides
      }) as unknown as NativeChatStructuredComposerTransport

    const order: string[] = []
    const okTransport = makeTransport({
      dispatchCommand: vi.fn(async (text: string) => {
        order.push(`cmd:${text}`)
        return { handled: true, accepted: true, error: null }
      }),
      send: vi.fn((text: string) => {
        order.push(`send:${text}`)
        return true
      })
    })
    const ok = await dispatchNativeChatStructuredComposerText(okTransport, 'foo', [], [], {
      interactionModeCommand: '/plan'
    })
    expect(ok).toEqual({ accepted: true, error: null, revealsTranscript: true })
    expect(order).toEqual(['cmd:/plan', 'send:foo'])
    expect(okTransport.send).toHaveBeenCalledWith('foo', [])

    const onPending = vi.fn()
    const refusedTransport = makeTransport({
      dispatchCommand: vi.fn(async () => ({ handled: true, accepted: false, error: null }))
    })
    expect(
      await dispatchNativeChatStructuredComposerText(
        refusedTransport,
        'foo',
        [],
        [],
        { interactionModeCommand: '/plan' },
        onPending
      )
    ).toEqual({ accepted: false, error: null, revealsTranscript: false })
    expect(refusedTransport.send).not.toHaveBeenCalled()
    expect(onPending).not.toHaveBeenCalled()

    const oversizedTransport = makeTransport({})
    const oversized = await dispatchNativeChatStructuredComposerText(
      oversizedTransport,
      'a'.repeat(300_000),
      [],
      [],
      { interactionModeCommand: '/plan' }
    )
    expect(oversized.accepted).toBe(false)
    expect(oversizedTransport.dispatchCommand).not.toHaveBeenCalled()
    expect(oversizedTransport.send).not.toHaveBeenCalled()

    const tooManySkillsTransport = makeTransport({})
    const skills = Array.from({ length: 17 }, (_, index) => ({
      name: `s${index + 1}`,
      path: `/skills/s${index + 1}/SKILL.md`
    }))
    await expect(
      dispatchNativeChatStructuredComposerText(
        tooManySkillsTransport,
        skills.map((skill) => `$${skill.name}`).join(' '),
        [],
        skills,
        { interactionModeCommand: '/plan' }
      )
    ).rejects.toThrow(SkillRefLimitError)
    expect(tooManySkillsTransport.dispatchCommand).not.toHaveBeenCalled()
    expect(tooManySkillsTransport.send).not.toHaveBeenCalled()
  })
})
