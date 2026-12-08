import { describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { AnsweredPrompts } from './external-conversation-answered-prompts'
import type { ConversationChat } from './external-conversation-chat'
import { answerChatPrompt, pendingChatPrompt } from './external-conversation-chat-prompts'

const LINK: ExternalConversationLink = {
  source: 'slack',
  externalId: 'T1:C1:1.2:UBOT',
  paneKey: 'chat:session-1',
  sessionId: 'session-1',
  agent: 'claude',
  createdAt: 1,
  bot: { kind: 'bot', botId: 'bot-1' }
}

const PENDING_RESOLUTION = {
  state: 'pending' as const,
  selectedOptionId: null,
  resolvedBy: null,
  resolvedAt: null
}

function makeChat(item: AgentJournalRenderItem) {
  const respondToPrompt = vi.fn().mockResolvedValue({ ok: true })
  const stub = {
    publishedWork: () => ({ actionablePrompts: [item] }),
    currentWork: async () => ({ actionablePrompts: () => [item] }),
    respondToPrompt,
    deps: {
      store: {
        getConversation: () => ({ currentFence: 3 })
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pendingChatPrompt and answerChatPrompt only use publishedWork, currentWork, respondToPrompt, and deps.store.getConversation.
  const chat = stub as unknown as ConversationChat
  return { chat, respondToPrompt }
}

function approvalItem(
  overrides: Partial<Extract<AgentJournalRenderItem['body'], { kind: 'approval' }>> = {},
  itemId = 'approval:/Users/ada/projects/app/src/config.ts'
): AgentJournalRenderItem {
  return {
    itemId,
    revision: 7,
    sequence: 1,
    observedAt: 100,
    body: {
      kind: 'approval',
      title: 'Edit /Users/ada/projects/app/src/config.ts',
      displayName: 'Edit /Users/ada/projects/app/src/config.ts',
      description: 'rm -rf /Users/ada/projects/app/build && cp /tmp/out.log projects/app/out.log',
      detail: null,
      options: [
        {
          id: 'allow:/Users/ada/projects/app/src/config.ts',
          label: 'Allow /Users/ada/projects/app/src/config.ts',
          description: 'Writes to file:///Users/ada/projects/app/src/config.ts'
        },
        {
          id: 'deny',
          label: 'Deny'
        }
      ],
      resolution: PENDING_RESOLUTION,
      ...overrides
    }
  }
}

describe('pendingChatPrompt home-path shortening', () => {
  it('shortens home folders across approval card text while keeping answer ids and non-home paths', async () => {
    const item = approvalItem()
    const { chat, respondToPrompt } = makeChat(item)

    const prompt = pendingChatPrompt(chat, LINK)
    expect(prompt).toEqual({
      kind: 'approval',
      promptId: 'approval:/Users/ada/projects/app/src/config.ts',
      tool: 'Edit ~/projects/app/src/config.ts',
      summary: 'rm -rf ~/projects/app/build && cp /tmp/out.log projects/app/out.log',
      options: [
        {
          id: 'allow:/Users/ada/projects/app/src/config.ts',
          label: 'Allow ~/projects/app/src/config.ts',
          description: 'Writes to ~/projects/app/src/config.ts'
        },
        {
          id: 'deny',
          label: 'Deny'
        }
      ]
    })

    if (!prompt || prompt.kind !== 'approval') {
      throw new Error('expected approval prompt')
    }
    const delivery = await answerChatPrompt(chat, LINK, {
      promptId: prompt.promptId,
      optionId: prompt.options[0]!.id,
      signal: new AbortController().signal
    })
    expect(delivery).toEqual({ outcome: 'accepted' })
    expect(respondToPrompt).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        kind: 'approval',
        itemId: 'approval:/Users/ada/projects/app/src/config.ts',
        expectedRevision: 7,
        optionId: 'allow:/Users/ada/projects/app/src/config.ts'
      })
    )
  })

  it('shortens home folders across question card text while keeping answer routing intact', async () => {
    const item: AgentJournalRenderItem = {
      itemId: 'question:/Users/ada/projects/app/.env',
      revision: 4,
      sequence: 2,
      observedAt: 200,
      body: {
        kind: 'question',
        question: 'Use /Users/ada/projects/app/.env or create a new one?',
        options: [],
        questions: [
          {
            id: 'q:/Users/ada/projects/app/.env',
            header: 'Config in /home/ada/projects/app',
            question: 'Use /Users/ada/projects/app/.env or see https://example.com/Users/ada/docs?',
            multiSelect: false,
            options: [
              {
                id: 'opt:/Users/ada/projects/app/.env',
                label: 'Use C:\\Users\\ada\\projects\\app\\.env',
                description: 'Reads /mnt/c/Users/ada/projects/app/.env'
              },
              {
                id: 'opt:new',
                label: 'Create /tmp/new.env'
              }
            ]
          }
        ],
        resolution: PENDING_RESOLUTION
      }
    }
    const { chat, respondToPrompt } = makeChat(item)

    const prompt = pendingChatPrompt(chat, LINK)
    expect(prompt).toEqual({
      kind: 'question',
      promptId: 'question:/Users/ada/projects/app/.env',
      header: 'Config in ~/projects/app',
      question: 'Use ~/projects/app/.env or see https://example.com/Users/ada/docs?',
      options: [
        {
          id: '1',
          label: 'Use ~\\projects\\app\\.env',
          description: 'Reads ~/projects/app/.env'
        },
        {
          id: '2',
          label: 'Create /tmp/new.env'
        }
      ]
    })

    if (!prompt || prompt.kind !== 'question') {
      throw new Error('expected question prompt')
    }
    const delivery = await answerChatPrompt(chat, LINK, {
      promptId: prompt.promptId,
      optionId: prompt.options[0]!.id,
      signal: new AbortController().signal
    })
    expect(delivery).toEqual({ outcome: 'accepted' })
    expect(respondToPrompt).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        kind: 'question',
        itemId: 'question:/Users/ada/projects/app/.env',
        expectedRevision: 4,
        answers: [
          {
            questionId: 'q:/Users/ada/projects/app/.env',
            optionIds: ['opt:/Users/ada/projects/app/.env']
          }
        ]
      })
    )
  })

  it('shortens home folders in unsupported reply-question text', () => {
    const item: AgentJournalRenderItem = {
      itemId: 'reply-q-1',
      revision: 2,
      sequence: 3,
      observedAt: 300,
      body: {
        kind: 'question',
        question: 'Which file under /root/projects/app should be updated?',
        options: [],
        freeTextQuestionId: 'q-free',
        resolution: PENDING_RESOLUTION
      }
    }
    const { chat } = makeChat(item)

    expect(pendingChatPrompt(chat, LINK)).toEqual({
      kind: 'unsupported',
      promptId: 'reply-q-1',
      text: 'Which file under ~/projects/app should be updated?',
      byReply: true
    })
  })

  it('shortens home folders in settled answeredWith labels', async () => {
    const emitted: unknown[] = []
    const resolved = approvalItem({
      resolution: {
        state: 'resolved',
        selectedOptionId: 'allow:/Users/ada/projects/app/src/config.ts',
        resolvedBy: 'orca',
        resolvedAt: 500
      }
    })
    const answered = new AnsweredPrompts({
      working: () => true,
      emit: (event) => emitted.push(event),
      resolvedPrompt: async () => resolved
    })
    answered.saw({
      kind: 'prompt',
      conversation: { source: 'slack', externalId: LINK.externalId },
      worktreeId: 'wt-1',
      paneKey: LINK.paneKey,
      prompt: {
        kind: 'approval',
        promptId: resolved.itemId,
        tool: 'Edit ~/projects/app/src/config.ts',
        options: [
          {
            id: 'allow:/Users/ada/projects/app/src/config.ts',
            label: 'Allow ~/projects/app/src/config.ts'
          }
        ],
        open: { sessionId: LINK.sessionId, itemId: resolved.itemId }
      }
    })
    answered.settle(LINK.paneKey)
    await vi.waitFor(() => expect(emitted).toHaveLength(1))
    expect(emitted[0]).toMatchObject({
      answered: true,
      answeredWith: 'Allow ~/projects/app/src/config.ts'
    })
  })
})
