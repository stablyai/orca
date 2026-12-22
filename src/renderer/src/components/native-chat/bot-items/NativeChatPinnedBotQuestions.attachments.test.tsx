// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { botItemCommentDraftScope } from '@/components/bots/items/bot-item-comment-draft'
import { botItemHeldAnswersScope } from '@/components/bots/items/bot-item-held-answers'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItemEvent } from '../../../../../shared/bots/bot-items'
import { botItemQuestionShape, type BotItemAsk } from '../../../../../shared/bots/bot-item-ask'
import {
  botItemHeldAnswer,
  writeBotItemHeldAnswers
} from '../../../../../shared/bots/bot-item-held-answers'
import { stageNativeChatDraftFile } from '../drafts/native-chat-draft-attachment-staging'
import { updateNativeChatComposerDraft } from '../drafts/native-chat-composer-draft-store'
import { NativeChatPinnedBotQuestions } from './NativeChatPinnedBotQuestions'

const ask: BotItemAsk = {
  questions: [
    { prompt: 'First?', options: [{ label: 'A1' }, { label: 'A2' }] },
    { prompt: 'Second?', options: [{ label: 'B1' }, { label: 'B2' }] }
  ]
}
const shape = botItemQuestionShape({ ask })
const item = makeTestBotItem(23, {
  status: 'needs_you',
  chat: { id: 'pip-home', kind: 'home', title: 'Home Chat' },
  question: { eventId: 'e230', text: 'First?\nSecond?', decisions: shape.decisions },
  lastEventId: 'e230',
  othersLastEventId: 'e230'
})
const events: BotItemEvent[] = [
  {
    id: 'e230',
    kind: 'commented',
    actor: { kind: 'bot', botId: 'pip', chatId: 'pip-home' },
    data: { text: 'First?\nSecond?', ask },
    at: 0
  }
]
const bot = makeTestBot({ id: 'pip', chatSessionId: 'pip-home' })

const host = vi.hoisted(() => ({
  commentOnBotItem: vi.fn(),
  prepareUpload: vi.fn(),
  uploadPaths: vi.fn()
}))

vi.mock('@/components/bots/items/use-bot-items', () => ({
  useBotItems: () => ({ read: { items: [item] } }),
  showBotItem: async () => ({ item, events: [] }),
  commentOnBotItem: host.commentOnBotItem
}))
vi.mock('@/components/bots/items/use-bot-item-view', () => ({
  useBotItemView: () => ({ item, events, eventsRead: true }),
  rereadBotItemView: () => {}
}))
vi.mock('@/components/bots/items/bot-item-link-context', () => ({
  useBotItemViewFileContext: () => ({
    runtimeContext: { worktreeId: 'wt-1', target: { kind: 'environment', environmentId: 'env-1' } }
  })
}))
vi.mock('@/components/bots/items/use-bot-item-comment-attachments', () => ({
  useBotItemCommentAttachments: () => ({
    session: { sessionId: 'bot-item:remote', runtimeEnvironmentId: 'env-1' },
    blocked: null,
    hostNotice: null
  })
}))
vi.mock('@/components/bots/bot-host-capability', () => ({ botHostTakes: () => true }))
vi.mock('@/lib/bot-host-views', () => ({ useBotHostOffline: () => false }))
vi.mock('../host-access/use-native-chat-host-outage', () => ({
  useNativeChatHostOutage: () => null
}))
vi.mock('../attachments/uploads/native-chat-session-attachment-upload', () => ({
  prepareNativeChatSessionAttachmentUpload: host.prepareUpload,
  uploadNativeChatSessionAttachmentPaths: host.uploadPaths,
  abortNativeChatSessionAttachmentUpload: vi.fn()
}))
vi.mock('../attachments/uploads/native-chat-attachment-owner', () => ({
  resolveNativeChatRuntimeSessionAttachmentOwner: (session: {
    sessionId: string
    runtimeEnvironmentId: string | null
  }) => ({
    kind: 'runtime-session' as const,
    sessionId: session.sessionId,
    environmentId: session.runtimeEnvironmentId,
    pairingRevision: 1
  })
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

it("uploads a held answer's file to the bot's host when the dock sends the last part", async () => {
  host.prepareUpload.mockResolvedValue({
    ok: true,
    target: {
      environmentId: 'env-1',
      sessionId: 'bot-item:remote',
      expectedEnvironmentPairingRevision: 1,
      expectedEnvironmentRuntimeId: 'rt-1'
    }
  })
  host.uploadPaths.mockImplementation(async (paths: string[]) => ({
    uploaded: paths.map((path) => ({
      sourcePath: path,
      path: path.replace('/local/', '/remote/')
    })),
    failed: []
  }))
  host.commentOnBotItem.mockResolvedValue({ eventId: 'e99' })
  stageNativeChatDraftFile(botItemCommentDraftScope(bot, item.uid), '/local/shot.png')
  updateNativeChatComposerDraft(
    botItemHeldAnswersScope(bot, item.uid, 'e230'),
    {
      text: writeBotItemHeldAnswers(shape, [
        botItemHeldAnswer('See [Image #1]', ['/local/shot.png']),
        null
      ])
    },
    'immediate'
  )
  render(
    <TooltipProvider>
      <NativeChatPinnedBotQuestions
        bot={bot}
        chat={{ sessionId: 'pip-home', target: { kind: 'local' } }}
        focusComposer={() => {}}
      />
    </TooltipProvider>
  )

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /B1/ }))
  })

  await waitFor(() => expect(host.commentOnBotItem).toHaveBeenCalledTimes(1), { timeout: 5000 })
  expect(host.commentOnBotItem.mock.calls[0]?.slice(1, 4)).toEqual([
    item.uid,
    expect.stringContaining('See [Image #1]'),
    ['/remote/shot.png']
  ])
})
