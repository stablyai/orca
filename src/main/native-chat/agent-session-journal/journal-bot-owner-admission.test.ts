import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { codexProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { createTrackedJournalOpener } from './store-lifecycle/journal-host-database-test-support'

it('captures ownership at dequeue after preparation and cannot rewrite an earlier admission', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-bot-admission-'))
  const opener = createTrackedJournalOpener()
  const owner = { kind: 'bot' as const, botId: 'bot-a', chatSessionId: 'chat' }
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'work' }]
  }
  const options = {
    stateDirectory: directory,
    identity: {
      sessionId: 'chat',
      workspaceId: 'workspace',
      hostId: 'local',
      agent: 'codex' as const,
      providerHandle: codexProviderHandle('thread')
    },
    captureBotUsageOwner: () => owner
  }
  try {
    let journal = await opener.open(options)
    await journal.appendSubmission({
      clientMessageId: 'first',
      fence: 1,
      payloadFingerprint: 'first',
      body,
      origin: 'host'
    })
    const queued = await journal.queuedMessages.insert({ messageId: 'queued', body })
    await journal.write(
      {
        kind: 'submission',
        input: {
          clientMessageId: 'dequeued',
          fence: 1,
          payloadFingerprint: queued.fingerprint,
          body,
          origin: 'host'
        },
        consume: { messageId: 'queued', expect: 'waiting' }
      },
      async () => {
        await Promise.resolve()
        owner.botId = 'bot-b'
        return { facts: { botUsageOwner: { kind: 'bot', botId: 'forged', chatSessionId: 'chat' } } }
      }
    )
    owner.botId = 'bot-c'
    await expect(
      journal.appendSubmission({
        clientMessageId: 'first',
        fence: 1,
        payloadFingerprint: 'first',
        body,
        origin: 'host'
      })
    ).rejects.toThrow()
    await opener.closeAll()
    journal = await opener.open(options)
    expect((await journal.reads.submission('first'))?.botUsageOwner).toEqual({
      kind: 'bot',
      botId: 'bot-a',
      chatSessionId: 'chat'
    })
    expect((await journal.reads.submission('dequeued'))?.botUsageOwner).toEqual({
      kind: 'bot',
      botId: 'bot-b',
      chatSessionId: 'chat'
    })
  } finally {
    await opener.closeAll()
    await rm(directory, { recursive: true, force: true })
  }
})
