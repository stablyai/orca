import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  agentSessionAttachmentReferences,
  agentSessionAttachmentStoreRoot
} from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { AgentSessionAttachmentStore } from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { sendToBot } from './bot-request-send'
import { RANGER_THREAD, setupBotMail } from './bot-recipient.test-fixture'
import type * as RecipientRouting from './recipient-routing'

vi.mock(
  '../../../../../bots/bot-session-tabs',
  async () => (await import('./bot-recipient.test-fixture')).botSessionTabsMock
)
vi.mock(
  '../../../../../bots/bot-chat-session',
  async () => (await import('./bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock(
  '../../../../../bots/bot-chat-mail-hold',
  async () => (await import('./bot-recipient.test-fixture')).botChatMailHoldMock
)
vi.mock(
  '../../../../../bots/bot-chat-status-line',
  async () => (await import('./bot-recipient.test-fixture')).botChatStatusLineMock
)
vi.mock('../../../../../bots/bot-mail-chat', async () => ({
  botHomeMailSession: async () => (await import('./bot-recipient.test-fixture')).DOCS_CHAT
}))
vi.mock('./recipient-routing', async (original) =>
  (await import('./bot-recipient.test-fixture')).recipientRoutingMock(
    await original<typeof RecipientRouting>()
  )
)
vi.mock('./bot-request-send', () => ({ sendToBot: vi.fn() }))

const harness = createOrchestrationRpcHarness()
let mail: ReturnType<typeof setupBotMail>
let folder = ''
let released: { sessionId: string; uploadIds: readonly string[] }[]

beforeEach(() => {
  mail = setupBotMail(harness)
  vi.mocked(sendToBot).mockReset()
  folder = mkdtempSync(join(tmpdir(), 'orca-send-commit-'))
  released = []
  const store = new AgentSessionAttachmentStore(agentSessionAttachmentStoreRoot(folder), {
    hasSession: () => true
  })
  setAgentSessionAttachmentStore(
    store,
    async (_sessionId, body) => [...agentSessionAttachmentReferences(store.rootDir, body)],
    async (sessionId, uploadIds) => {
      released.push({ sessionId, uploadIds })
    }
  )
})
afterEach(() => {
  setAgentSessionAttachmentStore(null)
  vi.restoreAllMocks()
  harness.cleanup()
  rmSync(folder, { recursive: true, force: true })
})

async function sendWithLocalFile() {
  const source = join(folder, 'proof.txt')
  writeFileSync(source, 'attachment')
  return mail.send(RANGER_THREAD, { to: 'bot:Docs', type: 'question', files: [source] })
}

it('discards copied files when bot mail refuses before admission', async () => {
  vi.mocked(sendToBot).mockRejectedValue(new Error('bot paused'))
  await expect(sendWithLocalFile()).rejects.toThrow('bot paused')

  expect(released).toHaveLength(1)
  expect(released[0]?.uploadIds).toHaveLength(1)
  expect(readdirSync(agentSessionAttachmentStoreRoot(folder))).toEqual([])
})

it('keeps copied files when post-admission receipt work fails', async () => {
  vi.mocked(sendToBot).mockImplementation(async (_context, input) => {
    input.onAdmissionCommitted?.()
    throw new Error('receipt persistence failed')
  })
  await expect(sendWithLocalFile()).rejects.toThrow('receipt persistence failed')

  expect(released).toHaveLength(0)
  expect(readdirSync(agentSessionAttachmentStoreRoot(folder))).toHaveLength(1)
})
