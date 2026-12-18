import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LOOK_AROUND_REFUSAL } from '../../../bots/bot-look-around-policy'
import { BOT_CALL_METHODS } from './bots-call'

const { ring, answer, startInChatWindow } = vi.hoisted(() => ({
  ring: vi.fn(),
  answer: vi.fn(),
  startInChatWindow: vi.fn()
}))

vi.mock('../../../bots/bot-session-tabs', () => ({
  // Each chat id is its bot's home chat; anything else is no bot's.
  botOfSession: (_bots: unknown, sessionId: string) =>
    sessionId.startsWith('chat-') ? { id: `bot-${sessionId}`, name: sessionId } : null
}))
vi.mock('../../../bots/bot-voice-call-ringer', () => ({
  botCallRinger: { reserve: () => true, ring, answer }
}))
vi.mock('../../../bots/bot-session-tab-show', () => ({ showBotSessionTab: async () => {} }))
vi.mock('../../../bots/bot-call-start-window', () => ({
  startBotCallInChatWindow: startInChatWindow
}))
vi.mock('../../construction/runtime-desktop-surface', () => ({
  getRuntimeDesktopSurface: () => ({ sendToRenderers: vi.fn() })
}))

type CallParams = { callerSessionId?: string; message?: string; wait?: boolean }
type CallContext = Parameters<(typeof BOT_CALL_METHODS)[0]['handler']>[1]
const CALL = {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the first method is bots.call, whose params these are.
  handler: BOT_CALL_METHODS[0].handler as (
    params: CallParams,
    context: CallContext
  ) => Promise<unknown>
}

function contextFor(verifiedSessionId: string | undefined) {
  const dispatchOwnerNotice = vi.fn()
  const context = {
    orchestrationCaller: verifiedSessionId ? { sessionId: verifiedSessionId } : undefined,
    runtime: {
      bots: { assertEnabled: () => {}, list: () => [] },
      lookAround: { botOfLook: (id: string) => (id === 'chat-look' ? 'bot-look' : null) },
      requireStore: () => ({ getSettings: () => ({ notifications: {} }) }),
      isWorkspaceNotificationMuted: () => false,
      dispatchOwnerNotice
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bots.call reads only these fields.
  return { context: context as unknown as CallContext, dispatchOwnerNotice }
}

describe('bots.call', () => {
  beforeEach(() => {
    ring.mockReset()
    ring.mockResolvedValue('accepted')
  })

  it('rings as the chat the host verified', async () => {
    const { context, dispatchOwnerNotice } = contextFor('chat-a')
    await expect(CALL.handler({ wait: false }, context)).resolves.toEqual({ outcome: 'ringing' })
    expect(ring).toHaveBeenCalledWith(
      expect.objectContaining({ botId: 'bot-chat-a', sessionId: 'chat-a' })
    )
    expect(dispatchOwnerNotice).toHaveBeenCalledOnce()
  })

  it('never rings as a chat the request names', async () => {
    // Another chat (or the owner's terminal) claiming chat-a's session id.
    await expect(
      CALL.handler({ callerSessionId: 'chat-a', wait: false }, contextFor('chat-b').context)
    ).rejects.toThrow("Run orca bot call from the bot's chat.")
    await expect(
      CALL.handler({ callerSessionId: 'chat-a', wait: false }, contextFor(undefined).context)
    ).rejects.toThrow("Run orca bot call from the bot's chat.")
    expect(ring).not.toHaveBeenCalled()
  })

  it('refuses a look-around run and a session that is no bot’s chat', async () => {
    await expect(CALL.handler({ wait: false }, contextFor('chat-look').context)).rejects.toThrow(
      LOOK_AROUND_REFUSAL
    )
    await expect(CALL.handler({ wait: false }, contextFor('owner-shell').context)).rejects.toThrow(
      "Run orca bot call from the bot's chat."
    )
    expect(ring).not.toHaveBeenCalled()
  })
})

describe('bots.call.answer', () => {
  it('starts an accepted call in the window that shows its chat, with the greeting the bot rang with', async () => {
    answer.mockReturnValue({ botId: 'bot-1', sessionId: 'chat-1', message: 'Deploy is done' })
    const focus = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bots.call.answer reads only these fields.
    const context = {
      caller: { kind: 'desktop' },
      runtime: {
        bots: { list: () => [{ id: 'bot-1', folderWorkspaceId: 'home' }] },
        focusLaunchedChatInHostWindow: focus
      }
    } as unknown as CallContext
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the second method is bots.call.answer.
    const answerCall = BOT_CALL_METHODS[1].handler as (
      params: { callId: string; outcome: 'accepted' | 'declined' | 'missed' },
      context: CallContext
    ) => Promise<unknown>
    await expect(answerCall({ callId: 'c', outcome: 'accepted' }, context)).resolves.toEqual({
      sessionId: 'chat-1'
    })
    expect(focus).toHaveBeenCalledOnce()
    expect(startInChatWindow).toHaveBeenCalledWith(context.runtime, expect.any(String), {
      sessionId: 'chat-1',
      greeting: 'Deploy is done'
    })
  })
})
