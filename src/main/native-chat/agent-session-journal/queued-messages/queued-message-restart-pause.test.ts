import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { createTrackedJournalOpener } from '../store-lifecycle/journal-host-database-test-support'

const journals = createTrackedJournalOpener({ legacyInputs: true })
const roots: string[] = []
afterEach(async () => {
  await journals.closeAll()
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

function message(text: string): AgentJournalMessageItem {
  return { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
}

it("a mail turn after a restart lifts the restart's hold on a person's card", async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-restart-pause-'))
  roots.push(root)
  let clock = 1_000
  const journal = await journals.open({
    identity: {
      sessionId: 'session-p',
      workspaceId: 'ws-1',
      hostId: 'host-1',
      agent: 'claude',
      providerHandle: claudeProviderHandle('native-1', null)
    },
    stateDirectory: root,
    now: () => ++clock,
    mintEpoch: () => `epoch-${clock}`
  })
  await journal.queuedMessages.insert({
    messageId: 'P',
    body: message('P'),
    unattended: false,
    deliveryMode: 'queue'
  })
  await journal.appendQueueReopen(0)
  expect(await journal.queuedMessages.nextInputCard()).toBeNull()
  await journal.appendSubmission({
    clientMessageId: 'mail',
    body: message('mail'),
    payloadFingerprint: 'mail',
    source: { kind: 'agent' },
    origin: 'host',
    handoverRecorded: true,
    fence: 0
  })
  await journal.resolveDispatch({
    clientMessageId: 'mail',
    state: 'accepted',
    providerIdentity: null,
    fence: 0
  })
  expect((await journal.queuedMessages.nextInputCard())?.messageId).toBe('P')
})
