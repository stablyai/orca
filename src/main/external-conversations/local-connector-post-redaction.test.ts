// Every way text leaves for a chat app this computer posts to itself, with a login token in it.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { ConnectorActionArgs } from '#shared/connector-action-contract'
import { capAnswer } from '../connector-cloud/connector-snapshot'
import { clipIMessage } from '../imessage/imessage-prompt'
import { prepareAnswerDelivery } from '../lark/lark-cards'
import { registerLocalChatActions } from '../local-connectors/chat-actions'
import { prepareLocalOutboundFile } from '../local-connectors/outbound-files'
import { dispatchLocalConnectorAction } from '../runtime/rpc/methods/connectors/connector-act-scope'
import { chunkTelegramHtml, markdownToTelegramHtml } from '../telegram/telegram-format'
import { AnsweredPrompts } from './external-conversation-answered-prompts'
import type { ConversationChat } from './external-conversation-chat'
import { codexApprovalItem } from '../codex/structured/prompts/codex-structured-prompt-items'
import { pendingChatPrompt } from './external-conversation-chat-prompts'
import type { ConversationEvent, ConversationSnapshot } from './external-conversation-events'
import type { ExternalConversationHost } from './external-conversation-host'
import { asLocalBridge, WatchAudiences } from './external-conversation-watch-audiences'
import { localReplyText } from './local-connector-replies'

// Invented, and put together at runtime so no secret scanner takes it for a real one.
const TOKEN = [`eyJ${'FAKEheader1'}`, `eyJ${'FAKEpayload2'.repeat(20)}`, 'FAKEsignature3'].join('.')
const GONE = '[login token removed]'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((clean) => clean()))

const answer = (prose: string) =>
  localReplyText({ answerDeliveryId: 'a-1', outcome: 'answered', prose, filledAt: 1 })!

it('takes a token out of an answer before any app cuts or splits it', async () => {
  // The token lies across each app's limit.
  const across = (limit: number) => answer(`${'x'.repeat(limit - 100)} ${TOKEN} after`)

  const chunks = chunkTelegramHtml(markdownToTelegramHtml(across(4096)), 4096)
  expect(chunks.join('')).toContain(GONE)
  expect(chunks.join('')).not.toContain('FAKE')
  expect(chunks.every((chunk) => chunk.length <= 4096)).toBe(true)

  const lark = await prepareAnswerDelivery({ markdown: across(28 * 1024) })
  const larkText =
    lark.mode === 'card'
      ? JSON.stringify(lark.card)
      : `${JSON.stringify(lark.summaryCard)}${lark.fileBytes.toString()}`
  expect(larkText).toContain(GONE)
  expect(larkText).not.toContain('FAKE')

  expect(clipIMessage(across(4050))).not.toContain('FAKE')
})

it('takes a token out before an answer or an approval is cut to what a connector takes', () => {
  const capped = capAnswer(`${'x'.repeat(32_500)} ${TOKEN} ${'y'.repeat(9000)}`, 32 * 1024)
  expect(capped).toContain(GONE)
  expect(capped).not.toContain('FAKE')

  const item = {
    itemId: 'p-1',
    body: {
      kind: 'approval',
      title: 'Write',
      detail: `${'x'.repeat(1_400)} ${TOKEN} ${'y'.repeat(500)}`,
      options: [{ id: 'allow', label: 'Allow' }]
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a pending prompt reads only the published item here.
  const chat = {
    publishedWork: () => ({ actionablePrompts: [item] })
  } as unknown as ConversationChat
  const prompt = pendingChatPrompt(chat, {
    source: 'telegram',
    externalId: 'telegram:1:2:dm',
    sessionId: 's-1',
    agent: 'claude',
    paneKey: 'chat:s-1',
    createdAt: 1
  })
  expect(prompt).toMatchObject({
    promptId: 'p-1',
    summary: expect.stringContaining(GONE),
    options: [{ id: 'allow' }]
  })
  expect(JSON.stringify(prompt)).not.toContain('FAKE')
  expect(item.body.detail).toContain(TOKEN)
})

it('takes a token out of the picked label before it is cut to a card', async () => {
  const link = {
    source: 'telegram' as const,
    externalId: 'telegram:1:2:dm',
    sessionId: 's-1',
    agent: 'claude',
    paneKey: 'chat:s-1',
    createdAt: 1
  }
  const folder = { id: 'f-1', externalConversations: [link] }
  const heard: ConversationEvent[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settling reads only these.
  const answered = new AnsweredPrompts({
    store: {
      getRepos: () => [],
      getAllWorktreeMeta: () => ({}),
      getFolderWorkspaces: () => [folder],
      getFolderWorkspace: () => folder
    },
    now: () => 1,
    readHookRow: () => null,
    pendingPrompt: () => null,
    pendingPrompts: () => [{ itemId: 'p-2', observedAt: 2 }],
    resolvedPrompt: async () => ({
      body: {
        kind: 'approval',
        options: [{ id: 'o-1', label: `Use ${TOKEN}` }],
        resolution: { state: 'resolved', selectedOptionId: 'o-1' }
      }
    }),
    news: () => {},
    emit: (event: ConversationEvent) => heard.push(event)
  } as unknown as ConstructorParameters<typeof AnsweredPrompts>[0])
  answered.saw({
    kind: 'prompt',
    conversation: { source: 'telegram', externalId: link.externalId },
    worktreeId: 'w-1',
    paneKey: 'chat:s-1',
    prompt: {
      kind: 'approval',
      promptId: 'p-1',
      tool: 'Write',
      summary: 'Write',
      options: [{ id: 'o-1', label: 'Use' }],
      raisedBy: 'conversation',
      open: { sessionId: 's-1' }
    }
  })
  answered.settle('chat:s-1')
  await vi.waitFor(() => expect(heard).toHaveLength(1))
  expect(heard[0]).toMatchObject({ answered: true, answeredWith: `Use ${GONE}` })
})

it('takes a token out of questions, buttons and status lines, and keeps what answers them', () => {
  const pane = {
    conversation: { source: 'telegram' as const, externalId: 'telegram:1:2:dm' },
    worktreeId: 'w-1',
    paneKey: 'chat:s-1'
  }
  const prompt = {
    kind: 'question' as const,
    promptId: 'p-1',
    header: `Header ${TOKEN}`,
    question: `Is ${TOKEN} right?`,
    options: [{ id: 'o-1', label: `Use ${TOKEN}` }]
  }
  const heard: (ConversationSnapshot | ConversationEvent)[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a watch reads only localBridge of its host.
  const host = asLocalBridge({} as ExternalConversationHost)
  new WatchAudiences(() => false).watch(
    host,
    (event) => heard.push(event),
    (tell) => {
      tell({
        kind: 'snapshot',
        conversations: [{ ...pane, agent: 'claude', working: true, prompt, turnId: 1, activeAt: 1 }]
      })
      tell({ kind: 'prompt', ...pane, prompt, answered: true, answeredWith: `Use ${TOKEN}` })
      tell({ kind: 'activity', ...pane, turnId: 1, text: `Reading ${TOKEN}` })
      return () => {}
    }
  )
  const cleaned = {
    ...prompt,
    header: `Header ${GONE}`,
    question: `Is ${GONE} right?`,
    options: [{ id: 'o-1', label: `Use ${GONE}` }]
  }
  expect(heard).toMatchObject([
    { kind: 'snapshot', conversations: [{ ...pane, prompt: cleaned }] },
    { kind: 'prompt', ...pane, prompt: cleaned },
    { kind: 'prompt', prompt: cleaned, answeredWith: `Use ${GONE}` },
    { kind: 'activity', text: `Reading ${GONE}` }
  ])
  // What Orca itself shows is read from the same prompt.
  expect(prompt.question).toContain(TOKEN)
})

it('takes a token out of command line posts and edits, and out of file names', async () => {
  const acted: ConnectorActionArgs[] = []
  cleanups.push(
    registerLocalChatActions({
      source: 'lark',
      places: async () => [],
      capabilities: async () => null,
      resultPlaces: async () => ({ places: [], state: 'complete' as const }),
      resultPlace: async () => ({ ref: '', label: '', hasPerson: async () => false }),
      act: async ({ args }) => {
        acted.push(args)
        return { ok: true, result: {} }
      }
    })
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a local action reads only the seam here.
  const context = {
    runtime: {
      parts: {
        bots: {
          getExternalConversationSeam: () => null
        }
      }
    }
  } as unknown as Parameters<typeof dispatchLocalConnectorAction>[1]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub adapter never reads its bot.
  const bot = { id: 'b-1' } as Parameters<typeof dispatchLocalConnectorAction>[0]['bot']
  for (const verb of ['edit', 'attach'] as const) {
    const args = { text: `See ${TOKEN}`, postId: 'post-1' }
    const input = { bot, sessionId: 's-1', source: 'lark' as const, verb, ref: 'lark:a:b', args }
    await dispatchLocalConnectorAction(input, context, { verifiedSessionId: undefined })
  }
  expect(acted.map((args) => args.text)).toEqual([`See ${GONE}`, `See ${GONE}`])

  const dir = mkdtempSync(join(tmpdir(), 'post-redaction-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'a.log')
  writeFileSync(path, 'ok')
  expect(await prepareLocalOutboundFile('telegram', { path, name: `${TOKEN}.log` })).toMatchObject({
    item: { path, name: `${GONE}.log` }
  })
})

it('tells a plugin when a command is redacted, cut or missing, and only then', () => {
  const partial = (params: object, more: object = {}, source = 'plugin') => {
    const method = 'item/commandExecution/requestApproval'
    const body = { ...codexApprovalItem({ method, params, detail: null }), ...more }
    const chat = {
      publishedWork: () => ({ actionablePrompts: [{ itemId: 'p-1', body }] })
    }
    const link = { source, externalId: 'a:room:direct', sessionId: 's-1', agent: 'codex' }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a pending prompt reads only these.
    const read = pendingChatPrompt as (...of: unknown[]) => object | null
    const prompt = read(chat, link)
    expect(prompt).toMatchObject({ kind: 'approval' })
    return prompt && 'isPartial' in prompt
  }
  expect(partial({ command: 'ls -a' })).toBe(false)
  expect(partial({ command: `curl -H ${TOKEN}` })).toBe(true)
  expect(partial({ command: `curl -H ${TOKEN}` }, {}, 'telegram')).toBe(false)
  expect(partial({ reason: 'to look around' })).toBe(true)
  expect(partial({})).toBe(true)
  // As agents cut a long tool input.
  expect(partial({}, { detail: 'rm a b\u2026' })).toBe(true)
})
