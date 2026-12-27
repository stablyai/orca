import { describe, expect, it, vi } from 'vitest'
import { CONNECTOR_PROMPT_LIMITS } from '../../shared/connector-prompt-contract'
import type { ConnectorPrompt } from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { claudeApprovalItem } from '../claude/structured/journal/claude-structured-prompt-items'
import type { ConversationChat } from '../external-conversations/external-conversation-chat'
import {
  answerChatPrompt,
  pendingChatPrompt
} from '../external-conversations/external-conversation-chat-prompts'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import { toConnectorEvent } from './connector-event-wire'

// A relayed opencode2 elicitation's journal item id, shaped as the issue reported it.
const LONG_ID = `legacy:opencode2:${'1'.repeat(36)}:request%3Ag%3Arelay%253A${'2'.repeat(36)}%3Aelicitation%252Fcreate%253A0`
const LONG_OPTION = `allow:${'3'.repeat(140)}`

const link: ExternalConversationLink = {
  source: 'slack',
  externalId: 'T1:C1:1',
  sessionId: 'sess-1',
  agent: 'opencode2',
  paneKey: 'tab:1',
  createdAt: 1
}
type PromptEvent = Extract<ConversationEvent, { kind: 'prompt' }>
const conversation = { source: 'slack', externalId: 'T1:C1:1' } as const
const promptEvent = (prompt: ConnectorPrompt): PromptEvent => ({
  kind: 'prompt',
  conversation,
  worktreeId: 'wt',
  paneKey: 'tab:1',
  prompt
})
// Mirrors the cloud's opaque-id rule (non-empty, at most maxOpaqueIdLength).
const takenId = (id: string | undefined): boolean =>
  typeof id === 'string' && id.length > 0 && id.length <= CONNECTOR_PROMPT_LIMITS.maxOpaqueIdLength

describe('prompt ids longer than the cloud takes', () => {
  function approvalChat() {
    const approval = claudeApprovalItem({
      requestId: 'req-1',
      promptKey: 'bash-1',
      toolUseId: 'tu-1',
      toolName: 'Bash',
      kind: 'approval',
      displayName: 'Bash',
      input: { command: 'ls' },
      suggestions: [],
      questionIds: [],
      settle: () => undefined
    })
    const item = {
      itemId: LONG_ID,
      revision: 1,
      observedAt: 1,
      body: { ...approval, options: [{ id: LONG_OPTION, label: 'Allow' }] }
    }
    let published: { actionablePrompts: (typeof item)[] } | null = { actionablePrompts: [item] }
    const respondToPrompt = vi.fn(async () => ({ ok: true }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal ConversationChat stub with only what answering reads.
    const chat = {
      deps: { store: { getConversation: () => ({ currentFence: 1 }) } },
      publishedWork: () => published,
      currentWork: async () => ({ actionablePrompts: () => [item] }),
      mutations: { respondToPrompt }
    } as unknown as ConversationChat
    const pending = pendingChatPrompt(chat, link)
    const wire = pending && toConnectorEvent(promptEvent(pending), new Set())
    if (
      pending?.kind !== 'approval' ||
      wire?.kind !== 'prompt' ||
      wire.prompt.kind !== 'approval'
    ) {
      throw new Error('expected an approval prompt event')
    }
    // The live published entry can clear before the answer arrives.
    published = null
    const answerWith = (promptId: string, optionId: string) => ({
      promptId,
      optionId,
      signal: new AbortController().signal
    })
    const answer = answerWith(wire.prompt.promptId, wire.prompt.options[0]!.id)
    return { chat, pending, answer, answerWith, respondToPrompt }
  }

  it('reach the full prompt and option when answered by their wire ids', async () => {
    const { chat, answer, respondToPrompt } = approvalChat()
    expect(takenId(answer.promptId) && takenId(answer.optionId)).toBe(true)

    expect(await answerChatPrompt(chat, link, answer)).toEqual({ outcome: 'accepted' })
    expect(respondToPrompt).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ itemId: LONG_ID, optionId: LONG_OPTION })
    )
  })
})

it('lists what each choice means without losing a later question to the size limit', () => {
  const choices = (meaning: string) =>
    ['Red shed', 'Blue shed'].map((label, i) => ({ id: `o${i}`, label, description: meaning }))
  const ask = (source: ExternalConversationLink['source'], ...meanings: string[]) => {
    const questions = meanings.map((meaning, i) => ({
      id: `q${i}`,
      question: `Which shed for garden ${i + 1}?`,
      multiSelect: false,
      options: choices(meaning)
    }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a chat stub with only the open prompt.
    const chat = {
      publishedWork: () => ({
        actionablePrompts: [{ itemId: 'ask-1', revision: 1, body: { kind: 'question', questions } }]
      })
    } as unknown as ConversationChat
    return pendingChatPrompt(chat, { ...link, source, bot: { kind: 'bot', botId: 'garden' } })
  }
  const listed =
    'Which shed for garden 1?\n\n\u2022 Red shed: Holds the mower.\n\u2022 Blue shed: Holds the mower.'
  expect(ask('slack', 'Holds the mower.')).toMatchObject({ kind: 'question', question: listed })
  expect(ask('github', 'Holds the mower.')).toMatchObject({ question: 'Which shed for garden 1?' })

  const long = '\u5de5\u5177 '.repeat(300)
  const several = ask('slack', long, long, long, long)
  const text = several?.kind === 'unsupported' ? (several.text ?? '') : ''
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(1500)
  expect(text.match(/\u2022 (?:Red|Blue) shed: \u5de5.*\u2026$/gmu)).toHaveLength(8)
  expect(text).toContain('4. Which shed for garden 4?')
})
