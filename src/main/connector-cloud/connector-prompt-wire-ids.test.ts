import { describe, expect, it, vi } from 'vitest'
import { CONNECTOR_PROMPT_LIMITS } from '../../shared/connector-prompt-contract'
import type { ConnectorPrompt } from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { claudeApprovalItem } from '../claude/structured/journal/claude-structured-prompt-items'
import type { ConversationChat } from '../external-conversations/external-conversation-chat'
import { answerConversation } from '../external-conversations/external-conversation-answer'
import {
  answerChatPrompt,
  pendingChatPrompt
} from '../external-conversations/external-conversation-chat-prompts'
import type {
  ConversationEvent,
  ConversationEvents,
  ConversationSnapshot
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationLinkStore } from '../external-conversations/external-conversation-links'
import { setPromptPublication } from '../external-conversations/external-conversation-prompt-publication'
import { ShownPrompts } from '../external-conversations/external-conversation-snapshot-prompts'
import { toConnectorEvent } from './connector-event-wire'
import { ConnectorPromptPublications } from './connector-prompt-publications'
import { connectorSnapshot } from './connector-snapshot'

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
  it('go in the snapshot as ids the cloud takes, every conversation kept', () => {
    const entry = (n: number, prompt: ConnectorPrompt) => ({
      conversation: { source: 'slack', externalId: `T1:C1:${n}` } as const,
      worktreeId: 'wt',
      paneKey: `tab:${n}`,
      agent: 'opencode2' as const,
      working: true,
      prompt,
      turnId: 1,
      activeAt: 1
    })
    const event: ConversationSnapshot = {
      kind: 'snapshot',
      conversations: [
        entry(1, { kind: 'unsupported', promptId: LONG_ID }),
        entry(2, { kind: 'question', promptId: 'short', question: 'Q?', options: [] })
      ]
    }
    const ids = connectorSnapshot(event, 10).snapshot.conversations.map(
      (wire) => wire.prompt?.promptId
    )
    expect(ids).toHaveLength(2)
    expect(ids.every(takenId)).toBe(true)
    expect(ids[1]).toBe('short')
  })

  it('stay shown by their own id once the cloud took the wire form', () => {
    const event = promptEvent({ kind: 'unsupported', promptId: LONG_ID })
    const shown = new ShownPrompts()
    setPromptPublication(event, shown.offer(link, LONG_ID))
    const publications = new ConnectorPromptPublications()
    const wire = toConnectorEvent(event, new Set())!
    publications.bind(event, wire)
    const request = publications.requestsFor([wire])!
    request.started()
    request.settled(204)
    expect(shown.restate(link, () => 'pending')?.prompt?.promptId).toBe(LONG_ID)
  })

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
      respondToPrompt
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

  it('stay raw for local bridges and are digested only on the wire', () => {
    const { pending, answer } = approvalChat()
    expect(pending.promptId).toBe(LONG_ID)
    expect(pending.options[0]!.id).toBe(LONG_OPTION)
    expect(answer.promptId).not.toBe(LONG_ID)
    expect(answer.optionId).not.toBe(LONG_OPTION)
  })

  it('reach the full prompt when a local bridge answers by its own ids', async () => {
    const { chat, pending, answerWith, respondToPrompt } = approvalChat()
    // A Lark card posts back the raw option id it was built with.
    const local = answerWith(pending.promptId, pending.options[0]!.id)

    expect(await answerChatPrompt(chat, link, local)).toEqual({ outcome: 'accepted' })
    expect(respondToPrompt).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ itemId: LONG_ID, optionId: LONG_OPTION })
    )
  })

  it('take either form of the option id with either form of the prompt id', async () => {
    const { chat, pending, answer, answerWith, respondToPrompt } = approvalChat()

    expect(await answerChatPrompt(chat, link, answerWith(LONG_ID, answer.optionId))).toEqual({
      outcome: 'accepted'
    })
    expect(await answerChatPrompt(chat, link, answerWith(answer.promptId, LONG_OPTION))).toEqual({
      outcome: 'accepted'
    })
    expect(respondToPrompt).toHaveBeenCalledTimes(2)
    for (const call of [1, 2]) {
      expect(respondToPrompt).toHaveBeenNthCalledWith(
        call,
        expect.anything(),
        expect.objectContaining({ itemId: LONG_ID, optionId: pending.options[0]!.id })
      )
    }
  })

  it('are taken from the shown prompts by their own id when answered', async () => {
    const { chat, answer } = approvalChat()
    const store: ExternalConversationLinkStore = {
      getWorktreeMeta: (id) => (id === 'wt' ? { externalConversations: [link] } : undefined),
      setWorktreeMeta: () => {},
      getRepos: () => [],
      getAllWorktreeMeta: () => ({ wt: { externalConversations: [link] } })
    }
    const answering = vi.fn(() => () => {})
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answering is all answerConversation reads of the events.
    const events = { answering } as unknown as ConversationEvents
    const host = {
      chat: { current: () => chat, ensure: async () => chat, onChanged: () => () => {} }
    }
    expect(await answerConversation(host, { store, events }, conversation, answer)).toEqual({
      outcome: 'accepted'
    })
    expect(answering).toHaveBeenCalledWith(link.paneKey, LONG_ID)
  })
})
