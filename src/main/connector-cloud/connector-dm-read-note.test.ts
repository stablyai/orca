import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { ConnectorConversation } from '../../shared/connectors/connector-cloud-contract'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION as SESSION } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { DeliveryReceipts } from '../external-conversations/external-conversation-delivery-receipts'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import { writeLink } from '../external-conversations/external-conversation-links'
import { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { dispatchDelivery } from './connector-deliveries'
import { BARE_MENTION_NOTE } from './connector-delivery-notes'

// A delivery through the real seam into the real chat host: what the agent reads is the journaled
// message. Only the agent's provider is a stand-in (the rig's).
const PLACE_ID = Buffer.from(JSON.stringify(['bot', 'bot1'])).toString('base64url')
// Each read command whole, flags included, up to its closing backtick.
const READ = /orca slack read [^`\n]*/g

let rig: QueuedMessageTestRig | undefined
let orchestration: OrchestrationDb
beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-dm-read-note-'))
  orchestration = new OrchestrationDb(join(testState.dir, 'orchestration.db'))
})
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
  orchestration.close()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

type Options = { source?: 'slack' | 'linear'; asker?: false; bareMention?: true }

/** One delivery into a fresh chat, and that message as the chat's journal holds it. A send goes to
 *  the chat its conversation is already linked to. */
async function delivered(
  kind: 'start' | 'send',
  externalId: string,
  options: Options = {}
): Promise<string> {
  await rig?.dispose()
  rig = await createQueuedMessageTestRig()
  const chatHost = rig.host
  const store = createStore()
  const group = store.createProjectGroup({
    name: 'Bots',
    parentPath: testState.dir,
    connectionId: null,
    parentGroupId: null,
    createdFrom: 'manual'
  })
  const folder = store.createFolderWorkspace({
    projectGroupId: group.id,
    folderPath: testState.dir
  })
  const worktreeId = folderWorkspaceKey(folder.id)
  const conversation: ConnectorConversation = { source: options.source ?? 'slack', externalId }
  if (kind === 'send') {
    writeLink(
      store,
      { worktreeId, sshHostId: null },
      {
        ...conversation,
        sessionId: SESSION,
        agent: 'codex',
        paneKey: 'pane-1',
        bot: { kind: 'bot', botId: 'bot1' },
        createdAt: 1
      }
    )
    await store.flushPendingOrThrowAsync()
  }
  const seam = new ExternalConversationSeam({
    store,
    receipts: new DeliveryReceipts(() => orchestration),
    onWorkspaceRemoved: () => () => {},
    readHookRow: () => null,
    onAgentPaneChange: () => () => {}
  })
  const host: ExternalConversationHost = {
    chat: { current: () => chatHost, ensure: async () => chatHost, onChanged: () => () => {} },
    bots: {
      refusal: () => null,
      open: async () => ({ worktreeId, sessionId: SESSION, agent: 'codex' }),
      workLinks: async () => []
    }
  }
  // A ref in what they wrote never becomes the one to read.
  const words = `${kind} slack:T9:D9`
  const asker =
    options.asker === false
      ? {}
      : {
          asker: {
            userId: 'U1',
            role: 'member',
            place: { kind: 'direct_message', id: 'D1' },
            text: words,
            context: [],
            messageRef: 'slack:T1:D1:D1:1800000000.000200'
          }
        }
  const raw = {
    expiresAt: 1_900_000_000_000,
    conversation,
    deliveryId: `d-${kind}`,
    ...asker,
    ...(kind === 'start'
      ? { kind, agent: 'codex', placeId: PLACE_ID, prompt: words }
      : { kind, text: words }),
    ...(options.bareMention ? { bareMention: true } : {})
  }
  const dispatched = dispatchDelivery(
    seam,
    host,
    { runTrigger: async () => false },
    raw,
    () => 60_000
  )
  expect(await dispatched?.done).toMatchObject({ outcome: 'accepted' })
  return await sentText(words)
}

/** The chat's sent message that carries `words`. */
async function sentText(words: string): Promise<string> {
  const journal = (await rig!.host.conversation(SESSION)).journal
  const ids = (await journal.reads.sendFingerprints()).map((sent) => sent.clientMessageId)
  const texts = (await journal.reads.historySourceItems(ids)).flatMap(({ body }) =>
    body.kind === 'message'
      ? body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
      : []
  )
  const [text, ...more] = texts.filter((each) => each.includes(words))
  if (text === undefined || more.length > 0) {
    throw new Error(`not one sent message with ${words}`)
  }
  return text
}

const reads = (text: string) => text.match(READ) ?? []

const BOUNDED = ['orca slack read slack:T1:D1 --limit 10']
const KINDS = ['start', 'send'] as const

describe('a Slack DM delivery reaches its chat', () => {
  it.each(KINDS)('at the top level, a %s names the DM from the key, bounded', async (kind) => {
    expect(reads(await delivered(kind, 'T1:D1:D1:U0BOT'))).toEqual(BOUNDED)
  })

  it.each(KINDS)('without an asker, a %s still names it', async (kind) => {
    expect(reads(await delivered(kind, 'T1:D1:D1:U0BOT', { asker: false }))).toEqual(BOUNDED)
  })

  it('a bare mention keeps its own note on the start', async () => {
    const start = await delivered('start', 'T1:D1:D1:U0BOT', { bareMention: true })
    expect(start).toContain(BARE_MENTION_NOTE)
    expect(reads(start)).toEqual([])
  })

  it.each([
    ['a DM thread', 'T1:D1:1800000000.000100:U0BOT'],
    ['a channel thread', 'T1:C1:1800000000.000100:U0BOT'],
    ['no bot user', 'T1:D1:D1'],
    ['a mismatched channel', 'T1:D1:D2:U0BOT'],
    ['an extra part', 'T1:D1:D1:U0BOT:X'],
    ['a bare D', 'T1:D:D:U0BOT'],
    ['a non-user bot slot', 'T1:D1:D1:B0BOT']
  ])('%s gets no DM read', async (_name, externalId) => {
    for (const kind of KINDS) {
      expect(reads(await delivered(kind, externalId))).toEqual([])
    }
  })

  it('another source with a DM-shaped key gets no DM read', async () => {
    for (const kind of KINDS) {
      expect(reads(await delivered(kind, 'T1:D1:D1:U0BOT', { source: 'linear' }))).toEqual([])
    }
  })
})
