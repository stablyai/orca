import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOOK_AROUND_REFUSAL, REPLY_ONLY_REFUSAL } from '../../../bots/bot-look-around-policy'
import { BOT_CALL_METHODS, BOT_CALL_START_TIMEOUT_MS } from './bots-call'

const { ring, answer, take, showBotSessionTab, startInChatWindow, broadcast } = vi.hoisted(() => ({
  ring: vi.fn(),
  answer: vi.fn(),
  take: vi.fn(),
  showBotSessionTab: vi.fn(),
  startInChatWindow: vi.fn(),
  broadcast: vi.fn()
}))

vi.mock('../../../bots/bot-session-tabs', () => ({
  // Each chat id is its bot's home chat; anything else is no bot's.
  botOfSession: (_bots: unknown, sessionId: string) =>
    sessionId.startsWith('chat-') ? { id: `bot-${sessionId}`, name: sessionId } : null
}))
vi.mock('../../../bots/bot-voice-call-ringer', () => ({
  botCallRinger: { reserve: () => true, ring, answer, take }
}))
vi.mock('../../../bots/bot-session-tab-show', () => ({
  showBotSessionTab: (...args: unknown[]) => showBotSessionTab(...args)
}))
vi.mock('../../../bots/bot-call-start-window', () => ({
  startBotCallInChatWindow: startInChatWindow
}))
vi.mock('../../construction/runtime-desktop-surface', () => ({
  getRuntimeDesktopSurface: () => ({ sendToRenderers: broadcast })
}))
vi.mock('../../../bots/tool-relay/bot-tool-relay', () => ({
  // token-<chat> is the token Orca handed the run of that chat's bot.
  botToolRelay: {
    botOf: (token: string) => (token.startsWith('token-') ? `bot-${token.slice(6)}` : null)
  }
}))

type CallParams = { botToken?: string; callerSessionId?: string; message?: string; wait?: boolean }
type CallContext = Parameters<(typeof BOT_CALL_METHODS)[0]['handler']>[1]
const CALL = {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the first method is bots.call, whose params these are.
  handler: BOT_CALL_METHODS[0].handler as (
    params: CallParams,
    context: CallContext
  ) => Promise<unknown>
}

const BOTS = ['chat-a', 'chat-b', 'chat-look', 'chat-tidy'].map((chat) => ({
  id: `bot-${chat}`,
  name: chat
}))

/** The context of a request whose session evidence names `evidenceSessionId`: the host checks that
 *  the session runs here, not who sent the request, so any local caller may name any live chat. */
function contextFor(evidenceSessionId: string | undefined) {
  const dispatchOwnerNotice = vi.fn()
  const context = {
    orchestrationCaller: evidenceSessionId ? { sessionId: evidenceSessionId } : undefined,
    runtime: {
      bots: { assertEnabled: () => {}, enabled: () => true, list: () => BOTS },
      lookAround: {
        botOfLook: (id: string) => (id === 'chat-look' ? 'bot-chat-look' : null),
        botOfTidyUp: (id: string) => (id === 'chat-tidy' ? 'bot-chat-tidy' : null)
      },
      requireStore: () => ({ getSettings: () => ({ notifications: {} }) }),
      isWorkspaceNotificationMuted: () => false,
      dispatchOwnerNotice
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bots.call reads only these fields.
  return { context: context as unknown as CallContext, dispatchOwnerNotice }
}

const NOT_FROM_A_BOT_CHAT = "Run orca bot call from the bot's chat."

describe('bots.call', () => {
  beforeEach(() => {
    ring.mockReset()
    ring.mockResolvedValue('accepted')
    broadcast.mockReset()
  })

  it("rings as the bot whose token its run holds, from that bot's chat", async () => {
    const { context, dispatchOwnerNotice } = contextFor('chat-a')
    await expect(CALL.handler({ botToken: 'token-chat-a', wait: false }, context)).resolves.toEqual(
      { outcome: 'ringing' }
    )
    expect(ring).toHaveBeenCalledWith(
      expect.objectContaining({ botId: 'bot-chat-a', sessionId: 'chat-a' })
    )
    // The ring names the bot's home, so the window relay can keep it off a teammate's workspace.
    expect(broadcast).toHaveBeenCalledWith(
      'bots:incomingCall',
      expect.objectContaining({ botId: 'bot-chat-a', worktreeId: expect.any(String) })
    )
    expect(dispatchOwnerNotice).toHaveBeenCalledOnce()
  })

  it("never rings as a bot from a session id alone, even one passed as the host's evidence", async () => {
    // chat-a's session id forged as evidence: without chat-a's bot token nothing rings.
    for (const botToken of [undefined, 'token-chat-b', 'not-a-token']) {
      await expect(
        CALL.handler(
          { wait: false, ...(botToken ? { botToken } : {}) },
          contextFor('chat-a').context
        )
      ).rejects.toThrow()
    }
    // A request naming another chat than its evidence, or naming one with no evidence.
    await expect(
      CALL.handler(
        { botToken: 'token-chat-a', callerSessionId: 'chat-a', wait: false },
        contextFor('chat-b').context
      )
    ).rejects.toThrow(NOT_FROM_A_BOT_CHAT)
    await expect(
      CALL.handler(
        { botToken: 'token-chat-a', callerSessionId: 'chat-a', wait: false },
        contextFor(undefined).context
      )
    ).rejects.toThrow(NOT_FROM_A_BOT_CHAT)
    expect(ring).not.toHaveBeenCalled()
  })

  it('refuses a look-around run, a tidy-up run, and a session that is no bot’s chat', async () => {
    await expect(
      CALL.handler({ botToken: 'token-chat-look', wait: false }, contextFor('chat-look').context)
    ).rejects.toThrow(LOOK_AROUND_REFUSAL)
    await expect(
      CALL.handler({ botToken: 'token-chat-tidy', wait: false }, contextFor('chat-tidy').context)
    ).rejects.toThrow(REPLY_ONLY_REFUSAL)
    await expect(
      CALL.handler({ botToken: 'token-chat-a', wait: false }, contextFor('owner-shell').context)
    ).rejects.toThrow(NOT_FROM_A_BOT_CHAT)
    expect(ring).not.toHaveBeenCalled()
  })
})

function answerContext() {
  const focus = vi.fn()
  const context = {
    caller: { kind: 'desktop' },
    runtime: {
      bots: { list: () => [{ id: 'bot-1', folderWorkspaceId: 'home' }] },
      focusLaunchedChatInHostWindow: focus
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bots.call.answer reads only these fields.
  return { context: context as unknown as CallContext, focus }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the second method is bots.call.answer.
const answerCall = BOT_CALL_METHODS[1].handler as (
  params: { callId: string; outcome: 'accepted' | 'declined' | 'missed' },
  context: CallContext
) => Promise<unknown>

describe('bots.call.answer', () => {
  beforeEach(() => {
    answer.mockReset()
    take.mockReset()
    showBotSessionTab.mockReset()
    showBotSessionTab.mockResolvedValue(undefined)
    startInChatWindow.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('refuses non-desktop callers before claiming or answering the ring', async () => {
    for (const caller of [
      { kind: 'local-cli' },
      { kind: 'paired-device', deviceId: 'phone' },
      undefined
    ]) {
      const { context } = answerContext()
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test caller override.
      const nonDesktop = { ...context, caller } as unknown as CallContext
      await expect(answerCall({ callId: 'c', outcome: 'accepted' }, nonDesktop)).rejects.toThrow(
        'forbidden'
      )
      await expect(answerCall({ callId: 'c', outcome: 'declined' }, nonDesktop)).rejects.toThrow(
        'forbidden'
      )
    }
    expect(take).not.toHaveBeenCalled()
    expect(answer).not.toHaveBeenCalled()
  })

  it('starts an accepted call in the window that shows its chat, with the greeting the bot rang with', async () => {
    const settle = vi.fn()
    take.mockReturnValue({ botId: 'bot-1', sessionId: 'chat-1', message: 'Deploy is done', settle })
    startInChatWindow.mockReturnValue(true)
    const { context, focus } = answerContext()
    await expect(answerCall({ callId: 'c', outcome: 'accepted' }, context)).resolves.toEqual({
      sessionId: 'chat-1'
    })
    expect(focus).toHaveBeenCalledOnce()
    expect(startInChatWindow).toHaveBeenCalledWith(context.runtime, expect.any(String), {
      sessionId: 'chat-1',
      greeting: 'Deploy is done'
    })
    expect(settle).toHaveBeenCalledWith('accepted')
  })

  it('tells the owner and the bot when the chat window closed before the call started', async () => {
    const settle = vi.fn()
    take.mockReturnValue({ botId: 'bot-1', sessionId: 'chat-1', settle })
    startInChatWindow.mockReturnValue(false)
    await expect(
      answerCall({ callId: 'c', outcome: 'accepted' }, answerContext().context)
    ).rejects.toThrow("The bot's chat closed before the call could start.")
    // The bot hears the call went unanswered, so it may ring again.
    expect(settle).toHaveBeenCalledWith('missed')
  })

  it('bounds chat-open startup below the CLI deadline and ignores late completion', async () => {
    vi.useFakeTimers()
    let finishOpen: () => void = () => {}
    let openWanted: () => boolean = () => false
    showBotSessionTab.mockImplementation(
      (_runtime: unknown, _bot: unknown, _sessionId: unknown, open: { wanted: () => boolean }) => {
        openWanted = open.wanted
        return new Promise<void>((resolve) => {
          finishOpen = resolve
        })
      }
    )
    const settle = vi.fn()
    take.mockReturnValue({
      botId: 'bot-1',
      sessionId: 'chat-1',
      deadline: Date.now() + 10_000,
      settle
    })
    const { context, focus } = answerContext()
    const pending = answerCall({ callId: 'c', outcome: 'accepted' }, context)
    const handled = expect(pending).rejects.toThrow(
      "The bot's chat closed before the call could start."
    )
    expect(openWanted()).toBe(true)
    await vi.advanceTimersByTimeAsync(BOT_CALL_START_TIMEOUT_MS)
    await handled
    expect(settle).toHaveBeenCalledWith('missed')
    // The open itself is given up: its tab is not recorded or shown after the bot heard `missed`.
    expect(openWanted()).toBe(false)
    // Even if tab opening finishes after timeout, focus and start are never dispatched.
    finishOpen()
    await Promise.resolve()
    expect(focus).not.toHaveBeenCalled()
    expect(startInChatWindow).not.toHaveBeenCalled()
  })
})
