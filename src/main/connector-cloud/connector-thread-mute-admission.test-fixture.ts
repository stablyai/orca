// The real thread-mute path between a real store and real delivery receipts; only the agent's
// turn is a stand-in. Shared by the files that test what a bot's thread admits.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach } from 'vitest'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { ConnectorConversation } from '../../shared/connectors/connector-cloud-contract'
import { DeliveryReceipts } from '../external-conversations/external-conversation-delivery-receipts'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import { findLink, writeLink } from '../external-conversations/external-conversation-links'
import { readThreadMute } from '../external-conversations/external-conversation-link-writes'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { dispatchDelivery } from './connector-deliveries'
import { handleThreadMute, type ThreadMuteDeps } from './connector-thread-mute'
import { threadMuteSaves, threadMuteSaving } from './connector-thread-mute-saves'

export const THREAD = 'T1:C1:1800000000.000100'
export const FIRST: ConnectorConversation = { source: 'slack', externalId: `${THREAD}:U0BOT` }
export const SECOND: ConnectorConversation = { source: 'slack', externalId: `${THREAD}:U0TWO` }
// The first bot's link to another thread in the same channel.
export const ELSEWHERE: ConnectorConversation = {
  source: 'slack',
  externalId: 'T1:C1:1800000000.000900:U0BOT'
}
export const MUTED = { outcome: 'accepted', muted: true }

let sent = 0
export const send = (conversation: ConnectorConversation, text: string, extra = {}) => ({
  kind: 'send',
  deliveryId: `d${++sent}`,
  expiresAt: 1_900_000_000_000,
  conversation,
  text,
  asker: {
    userId: 'U1',
    role: 'member',
    place: { kind: 'public_channel', id: 'C1' },
    text,
    context: [],
    messageRef: `slack:${THREAD}:1800000000.000${200 + sent}`
  },
  ...extra
})

export const start = (conversation: ConnectorConversation, prompt: string, extra = {}) => ({
  kind: 'start' as const,
  deliveryId: `start${++sent}`,
  expiresAt: 1_900_000_000_000,
  conversation,
  agent: 'claude',
  placeId: Buffer.from(JSON.stringify(['bot', 'bot1'])).toString('base64url'),
  prompt,
  asker: {
    userId: 'U1',
    role: 'member',
    place: { kind: 'public_channel', id: 'C1' },
    text: prompt,
    context: [],
    messageRef: `slack:${THREAD}:1800000000.000${200 + sent}`
  },
  ...extra
})

let orchestration: OrchestrationDb | null = null

/** The orchestration database the delivery receipts live in. */
export function orchestrationDb(): OrchestrationDb {
  if (!orchestration) {
    throw new Error('call threadMuteStores() at the top of the test file')
  }
  return orchestration
}

/** Closes and reopens the orchestration database, as a restart does. */
export function reopenOrchestration(): void {
  orchestrationDb().close()
  orchestration = new OrchestrationDb(join(testState.dir, 'orchestration.db'))
}

/** Call once per test file, at its top: each test gets a fresh store and orchestration database. */
export function threadMuteStores(): void {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-thread-mute-'))
    orchestration = new OrchestrationDb(join(testState.dir, 'orchestration.db'))
  })
  afterEach(async () => {
    orchestrationDb().close()
    orchestration = null
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })
}

/** A bot home with two bots following one Slack thread, each on its own link. */
export async function botHome(muted: { first?: true; second?: true }) {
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
  const workspace = { worktreeId: folderWorkspaceKey(folder.id), sshHostId: null }
  for (const [key, botId, pane, isMuted] of [
    [FIRST, 'bot1', 'pane-1', muted.first],
    [SECOND, 'bot2', 'pane-2', muted.second],
    [ELSEWHERE, 'bot1', 'pane-3', undefined]
  ] as const) {
    writeLink(store, workspace, {
      ...key,
      sessionId: `session-${botId}`,
      agent: 'claude',
      paneKey: pane,
      bot: { kind: 'bot', botId },
      createdAt: 1,
      ...(isMuted ? { muted: true } : {})
    })
  }
  await store.flushPendingOrThrowAsync()
  return store
}

/** The real mute path between the real store and receipts; only the agent's turn is a stand-in. */
export function connector(
  store: ReturnType<typeof createStore>,
  receipts = new DeliveryReceipts(orchestrationDb),
  mentionsKnown = true,
  queue?: ThreadMuteDeps['queued'],
  // The bots set to answer their threads only when mentioned.
  mentionsOnly: readonly string[] = []
) {
  const turns: string[] = []
  const starts: string[] = []
  const automationsTaken: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mute path calls only these seam members.
  const seam = {
    receipts,
    linkedChat: (key: ConnectorConversation) => {
      const linked = findLink(store, key)
      return linked
        ? { worktreeId: linked.workspace.worktreeId, sessionId: linked.link.sessionId }
        : null
    },
    // As the real seam does, a turn runs under its own durable receipt.
    send: (_host: unknown, key: ConnectorConversation, id: string, message: { text: string }) =>
      receipts.run(key, id, 'connector.send', [message.text], async () => {
        turns.push(message.text)
        return { outcome: 'accepted' }
      }),
    start: async (
      _host: unknown,
      key: ConnectorConversation,
      id: string,
      input: { agent: string; target: string; prompt: string }
    ) => ({
      conversation: key,
      initial: receipts.run(
        key,
        id,
        'connector.start',
        [input.agent, input.target, input.prompt],
        async () => {
          starts.push(input.prompt)
          return { outcome: 'accepted' }
        }
      )
    })
  } as unknown as ExternalConversationSeam
  const deps = {
    waiting: new Map<string, Promise<unknown>>(),
    read: (key: ConnectorConversation) => readThreadMute(store, key),
    write: threadMuteSaves(store),
    saving: threadMuteSaving,
    mentionsKnown: () => mentionsKnown,
    mentionsOnly: (botId: string | null) =>
      botId === null ? mentionsOnly.length > 0 : mentionsOnly.includes(botId),
    queued:
      queue ??
      ((_key: ConnectorConversation, work?: () => Promise<unknown>) =>
        Promise.resolve(work?.()).then(() => undefined))
  }
  const machine = {
    runTrigger: async () => false,
    turnAutomations: (entries: readonly { automationId: string }[]) =>
      entries.length
        ? {
            note: 'automation',
            record: async () =>
              entries.forEach((entry) => automationsTaken.push(entry.automationId))
          }
        : null,
    threadMute: (
      delivery: Parameters<typeof handleThreadMute>[1],
      record: Parameters<typeof handleThreadMute>[2],
      carriedBefore?: Promise<boolean>
    ) => handleThreadMute(deps, delivery, record, carriedBefore)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stand-in seam never reads its host.
  const host = {} as ExternalConversationHost
  const dispatch = (raw: unknown) => dispatchDelivery(seam, host, machine, raw, () => 60_000)
  const deliver = async (raw: unknown) => await dispatch(raw)?.done
  return { dispatch, deliver, turns, starts, automationsTaken, seam, host, machine }
}
