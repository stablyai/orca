import { beforeEach, describe, expect, it } from 'vitest'
import { noteBotWorkerDone } from './bot-worker-done-mark'
import { resetBotChatReportMarks, takeBotChatReported } from './bot-chat-report-mark'
import type { Bot } from '../../shared/bot-types'

const BOT = { id: 'b1', folderWorkspaceId: 'fw-1', members: [] } as unknown as Bot
const bots = { list: () => [BOT] }
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow stub; the helper reads only the conversation's workspace.
const host = (workspaceId: string) =>
  ({
    deps: { store: { getConversation: () => ({ location: { workspaceId } }) } }
  }) as unknown as Parameters<typeof noteBotWorkerDone>[4]
const inBotHome = host('folder:fw-1')
const elsewhere = host('repo-1')

describe('noteBotWorkerDone', () => {
  beforeEach(() => resetBotChatReportMarks())

  it('marks a bot chat whose worker_done was recorded', () => {
    noteBotWorkerDone(
      bots,
      { orcaSessionId: 'chat-1' },
      'worker_done',
      { lifecycle: { action: 'completed' } },
      inBotHome
    )
    expect(takeBotChatReported('chat-1')).toBe(true)
  })

  it('ignores other mail types, rejected or suppressed reports, and chats outside a bot home', () => {
    noteBotWorkerDone(bots, { orcaSessionId: 'chat-2' }, 'heartbeat', {}, inBotHome)
    noteBotWorkerDone(
      bots,
      { orcaSessionId: 'chat-3' },
      'worker_done',
      { lifecycle: { action: 'rejected' } },
      inBotHome
    )
    noteBotWorkerDone(
      bots,
      { orcaSessionId: 'chat-4' },
      'worker_done',
      { lifecycle: { action: 'suppressed' } },
      inBotHome
    )
    noteBotWorkerDone(
      bots,
      { orcaSessionId: 'chat-5' },
      'worker_done',
      { lifecycle: { action: 'completed' } },
      elsewhere
    )
    noteBotWorkerDone(bots, { orcaSessionId: null }, 'worker_done', {}, inBotHome)
    for (const id of ['chat-2', 'chat-3', 'chat-4', 'chat-5']) {
      expect(takeBotChatReported(id)).toBe(false)
    }
  })
})
