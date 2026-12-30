import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

const close = vi.fn().mockResolvedValue(true)
vi.mock('../chats/bot-finished-chat-close', () => ({ closeFinishedBotChat: close }))
vi.mock('../chats/bot-session-tabs', () => ({ botOfSession: () => ({ id: 'bot-1' }) }))
vi.mock('../../runtime/rpc/methods/orchestration/messaging/bot-request-outcome', () => ({
  settleBotRequestTurn: vi.fn().mockResolvedValue(undefined)
}))

const { botTurnEnded } = await import('./bot-turn-ended')
const { markBotChatReported, resetBotChatReportMarks } = await import('../bot-chat-report-mark')
const runtime = {
  parts: { bots: { records: { list: () => [] } } }
} as unknown as OrcaRuntimeService

const settled = () => vi.waitFor(() => expect(close).toHaveBeenCalled())

describe('botTurnEnded', () => {
  beforeEach(() => {
    close.mockClear()
    resetBotChatReportMarks()
  })

  it('closes a finished chat as a task chat when its bot did not report done', async () => {
    botTurnEnded(runtime, 'chat-1', 'turn-1')
    await settled()
    expect(close).toHaveBeenCalledWith(runtime, 'bot-1', 'chat-1', 'task')
  })

  it('closes it as a reported chat once, when its bot sent worker_done this turn', async () => {
    markBotChatReported('chat-1')
    botTurnEnded(runtime, 'chat-1', 'turn-1')
    await settled()
    expect(close).toHaveBeenLastCalledWith(runtime, 'bot-1', 'chat-1', 'report')

    close.mockClear()
    botTurnEnded(runtime, 'chat-1', 'turn-2')
    await settled()
    expect(close).toHaveBeenLastCalledWith(runtime, 'bot-1', 'chat-1', 'task')
  })

  it('leaves a report mark made while the settlement waits for the next turn end', async () => {
    botTurnEnded(runtime, 'chat-1', 'turn-1')
    markBotChatReported('chat-1')
    await settled()
    expect(close).toHaveBeenLastCalledWith(runtime, 'bot-1', 'chat-1', 'task')

    close.mockClear()
    botTurnEnded(runtime, 'chat-1', 'turn-2')
    await settled()
    expect(close).toHaveBeenLastCalledWith(runtime, 'bot-1', 'chat-1', 'report')
  })
})
