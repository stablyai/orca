import { join } from 'node:path'
import { expect, it } from 'vitest'
import { connectorMessageShownText } from '../../shared/connector-asker-prompt'
import type {
  ConnectorAck,
  ConnectorAsker,
  ConnectorDelivery
} from '../../shared/connectors/connector-cloud-contract'
import { connectorAskerImages } from '../external-conversations/connector-asker-images'
import type { ConversationChat } from '../external-conversations/external-conversation-chat'
import { chatLink } from '../external-conversations/external-conversation-chat-delivery'
import { DeliveryReceipts } from '../external-conversations/external-conversation-delivery-receipts'
import { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { HOST_TEST_SESSION as SESSION } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { UNREADABLE_ANSWER } from './connector-cloud-request'
import { ConnectorDeliveryAcks } from './connector-delivery-acks'
import { fakeMachine } from './fake-connector-seam.test-fixture'

const KEY = { source: 'slack', externalId: 'T1:C1:1.2:UBOT' } as const
const CHAT = {
  worktreeId: 'folder:home',
  sessionId: SESSION,
  agent: 'codex',
  bot: { kind: 'bot-chat', botId: 'bot-1' }
} as const
const HEAD = '<@UBOT>'
const FOLLOW_UP = 'also check the logs'
const asker: ConnectorAsker = {
  userId: 'U1',
  role: 'owner',
  place: { kind: 'public_channel', id: 'C1' },
  text: HEAD,
  messageRef: 'slack:T1:C1:1.2:1.4',
  context: []
}
const deliveries: ConnectorDelivery[] = [
  {
    kind: 'send',
    conversation: KEY,
    expiresAt: 1_800_000_060_000,
    deliveryId: 'head',
    text: HEAD,
    bareMention: true,
    asker: {
      ...asker,
      earlierOwn: {
        messages: [
          {
            text: '',
            at: 1,
            messageRef: 'slack:T1:C1:1.2:1.3',
            files: [{ id: 'F1', name: 'image.png', type: 'image/png' }]
          }
        ]
      }
    }
  },
  {
    kind: 'send',
    conversation: KEY,
    expiresAt: 1_800_000_060_000,
    deliveryId: 'follower',
    text: FOLLOW_UP,
    asker: { ...asker, text: FOLLOW_UP, messageRef: 'slack:T1:C1:1.2:1.5' }
  }
]

it.each(['link write', 'reply observer', 'unavailable chat'] as const)(
  'reoffers a batch after losing the acknowledgement for a failed %s',
  async (failure) => {
    const rig = await createQueuedMessageTestRig()
    const path = join(rig.root, 'orchestration.db')
    const folder = {
      id: 'home',
      externalConversations: [chatLink(KEY, { ...CHAT, sessionId: 'previous-bot-chat' })]
    }
    const outbox = failure === 'reply observer' ? 'account-1' : null
    const reader = connectorAskerImages({
      read: async () => null,
      store: async () => {
        throw new Error('no image to store')
      }
    })

    async function offer(loseAck: boolean) {
      const db = new OrchestrationDb(path)
      const receipts = new DeliveryReceipts(() => db)
      const seam = new ExternalConversationSeam({
        receipts,
        askerImages: reader,
        store: {
          getWorktreeMeta: () => undefined,
          getAllWorktreeMeta: () => ({}),
          setWorktreeMeta: () => {},
          getRepos: () => [],
          getFolderWorkspaces: () => [folder],
          getFolderWorkspace: () => folder,
          updateFolderWorkspace: (_id, updates) => {
            if (!(loseAck && failure === 'link write')) {
              folder.externalConversations = updates.externalConversations
            }
          }
        },
        onWorkspaceRemoved: () => () => {},
        onAgentPaneChange: () => () => {},
        readHookRow: () => null,
        replyAdmitted: () => {
          if (loseAck && failure === 'reply observer') {
            throw new Error('reply observer unavailable')
          }
        }
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the seam uses the real host's chat API.
      const chat = rig.host as unknown as ConversationChat
      const sent: ConnectorAck[] = []
      const done = Promise.withResolvers<void>()
      let hello: number | null = 1
      const acks = new ConnectorDeliveryAcks({
        seam,
        host: {
          chat: {
            current: () => chat,
            ensure: async () => (loseAck && failure === 'unavailable chat' ? null : chat),
            onChanged: () => () => {}
          },
          bots: {
            refusal: () => null,
            agent: () => CHAT.agent,
            open: async () => CHAT,
            workLinks: async () => []
          }
        },
        machine: fakeMachine(() => null),
        helloRev: () => hello,
        random: () => 0,
        signal: seam.signal,
        imageReader: () => (outbox ? undefined : { signal: seam.signal, read: async () => null }),
        send: async (batch) => {
          sent.push(...batch)
          const doneCount = sent.filter((ack) => ack.step === 'done').length
          if (doneCount >= (loseAck ? 1 : deliveries.length)) {
            done.resolve()
          }
          return loseAck && doneCount > 0 ? UNREADABLE_ANSWER : null
        }
      })
      try {
        acks.deliverAll(deliveries, () => 30_000, outbox)
        await done.promise
        const recorded = await Promise.all(
          deliveries.map(({ deliveryId }) => receipts.recorded(KEY, deliveryId))
        )
        return { sent, recorded }
      } finally {
        hello = null
        acks.stop()
        seam.dispose('connectors_disabled')
        db.close()
      }
    }

    async function admittedMessages() {
      const journal = (await rig.host.conversation(SESSION)).journal
      const ids = (await journal.reads.sendFingerprints()).map(
        ({ clientMessageId }) => clientMessageId
      )
      return (await journal.reads.historySourceItems(ids)).map(({ body }) =>
        body.kind === 'message'
          ? body.blocks.flatMap((block) =>
              block.type === 'text' ? connectorMessageShownText(block.text) : []
            )
          : []
      )
    }

    try {
      const first = await offer(true)
      const beforeRestart = await admittedMessages()
      // Neither pickup nor the first done reached the service, so it reoffers the same IDs.
      expect(first.sent.every(({ step }) => step === 'done')).toBe(true)
      await rig.crashRestartHostFromDisk()
      const replay = await offer(false)
      const batch = [[`${HEAD}\n\n${FOLLOW_UP}`]]
      expect(await admittedMessages()).toEqual(batch)

      const unknown = { outcome: 'unknown', reason: 'writer_failed' }
      const accepted = { outcome: 'accepted' }
      const refused = { outcome: 'refused', reason: 'agent_not_reachable' }
      const preAdmission = failure === 'unavailable chat'
      const final = preAdmission ? accepted : unknown
      expect(beforeRestart).toEqual(preAdmission ? [] : batch)
      expect(first.recorded).toEqual(preAdmission ? [null, null] : [unknown, unknown])
      expect(first.sent[0]).toMatchObject({
        step: 'done',
        result: preAdmission ? refused : unknown
      })
      expect(replay.recorded).toEqual([final, final])
      const done = replay.sent.filter(({ step }) => step === 'done')
      expect(done).toHaveLength(2)
      expect(done).toEqual(
        expect.arrayContaining([
          { deliveryId: 'head', step: 'done', result: final },
          { deliveryId: 'follower', step: 'done', result: final }
        ])
      )
    } finally {
      await rig.dispose()
    }
  }
)
