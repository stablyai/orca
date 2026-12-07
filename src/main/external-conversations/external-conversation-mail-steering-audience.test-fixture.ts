import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionExecutionLocation } from '../../shared/agent-session/lifecycle/agent-session-record'
import { claudeProviderHandle } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import { BOT_ITEM_MAIL_SENDER } from '../../shared/bots/bot-item-mail-sender'
import { SLACK_MIRROR_FEATURE } from '../../shared/connectors/connector-slack-mirror-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { SqlAgentSessionJournal } from '../native-chat/agent-session-journal/journal-sql-store'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../runtime/agent-session/records/agent-session-record-store-test-harness'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import '../runtime/orchestration/db/contract-constants'
import '../runtime/orchestration/db/messages/mailbox-routing-page'
import '../runtime/orchestration/db/dispatch-row-writer'
import { structuredMailMessage } from '../runtime/orchestration/mailbox/structured-mail/structured-mail-source'
import { chatPaneKey } from './external-conversation-chat'
import { chatMailPlace, type ExternalConversationLinkStore } from './external-conversation-links'
import { SlackMirror } from './slack-mirror'
import type { SlackMirrorCloud } from './slack-mirror-cloud'

export const STEERING_SESSION_ID = testOrcaSessionId('a1b2c3d4')
export const STEERING_PANE_KEY = chatPaneKey(STEERING_SESSION_ID)
export const STEERING_FOLDER_ID = 'workspace-thread-steering'
export const STEERING_WORKTREE_ID = folderWorkspaceKey(STEERING_FOLDER_ID)
export const STEERING_THREAD = {
  source: 'slack' as const,
  externalId: 'T00TEST0001:C00TEST0001:1700000000.000001:U00TEST0001'
}
export const STEERING_BASE_TIME = 1_700_000_100_000
export const STEERING_SCOPE: AgentSessionExecutionLocation = {
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  wslDistro: null,
  workspaceId: STEERING_WORKTREE_ID,
  workspaceKind: 'folder'
}

export const statusRow = (state: 'working' | 'done', at: number): AgentStatusIpcPayload => ({
  paneKey: STEERING_PANE_KEY,
  state,
  prompt: '',
  connectionId: null,
  receivedAt: at,
  stateStartedAt: at,
  structuredHost: 'owned'
})

export const flushMicrotasks = async () => {
  for (let i = 0; i < 32; i += 1) {
    await Promise.resolve()
  }
}

const roots: string[] = []
const cleanups: (() => Promise<void>)[] = []

export function registerRigCleanup(fn: () => Promise<void>) {
  cleanups.push(fn)
}

export async function cleanupMailSteeringRigs() {
  for (const fn of cleanups.splice(0).toReversed()) {
    await fn()
  }
  await closeTestAgentSessionRecordStores()
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
}

export async function createSteeringStoreEnv(options: {
  linkKind: 'bot' | 'bot-chat' | 'plain'
  mirror?: boolean
}) {
  const root = await mkdtemp(join(tmpdir(), 'orca-mail-steering-audience-'))
  roots.push(root)
  let clock = STEERING_BASE_TIME
  const tick = (ms = 1_000) => {
    clock += ms
    return clock
  }
  const recordStore = await openTestAgentSessionRecordStore(root)
  const database = await openTestAgentSessionDatabase(root)
  const orchDb = new OrchestrationDb(':memory:')

  let folderRecord: { id: string; externalConversations?: ExternalConversationLink[] } = {
    id: STEERING_FOLDER_ID,
    externalConversations: [
      {
        ...STEERING_THREAD,
        sessionId: STEERING_SESSION_ID,
        agent: 'claude',
        paneKey: STEERING_PANE_KEY,
        ...(options.linkKind === 'plain'
          ? {}
          : { bot: { kind: options.linkKind, botId: 'agent-demo-1' } }),
        place: '#eng-updates',
        createdAt: STEERING_BASE_TIME - 10_000,
        ...(options.mirror ? { mirror: true, mirrorChosen: true } : {})
      }
    ]
  }
  const linkStore: ExternalConversationLinkStore = {
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: () => {},
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => [folderRecord],
    getFolderWorkspace: (id) => (id === STEERING_FOLDER_ID ? folderRecord : undefined),
    updateFolderWorkspace: (id, patch) => {
      if (id === STEERING_FOLDER_ID) {
        folderRecord = { ...folderRecord, ...patch }
      }
    }
  }

  const mirrorPosts: unknown[] = []
  const mirrorCloud: SlackMirrorCloud = {
    cloudFeatures: () => new Set([SLACK_MIRROR_FEATURE]),
    call: async (_path, body, schema) => {
      mirrorPosts.push(body)
      return { ok: true, value: schema.parse({ ts: '1700000000.000101' }) }
    }
  }
  const createMirror = (emitTurnEnd: ConstructorParameters<typeof SlackMirror>[0]['emitTurnEnd']) =>
    new SlackMirror({
      store: linkStore,
      cloud: () => (options.mirror ? mirrorCloud : null),
      orcaName: () => 'Owner',
      botSetting: () => options.mirror,
      readMessage: async () => null,
      emitTurnEnd,
      signal: new AbortController().signal
    })

  const reserveAndProve = async (expectedFence: number | null, suffix: string) => {
    const reserved = await recordStore.reserveOwner({
      sessionId: STEERING_SESSION_ID,
      location: STEERING_SCOPE,
      provider: 'claude',
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/.claude-test' },
      expectedFence,
      spawnToken: `spawn-${suffix}`,
      claimKeyId: `key-${suffix}`,
      handoffOperationId: null,
      probe:
        expectedFence === null ? { outcome: 'reservation-unused' } : { outcome: 'exit-observed' },
      operation: {
        callerKey: `client-${suffix}`,
        operationId: `${tick()}-${suffix.padEnd(32, '1')}`,
        fingerprint: `fp-${suffix}`
      },
      now: clock
    })
    const nextFence = reserved.record.lease.runtimeFence
    await recordStore.commitProcessIdentity({
      sessionId: STEERING_SESSION_ID,
      fence: nextFence,
      process: {
        hostId: 'local',
        pid: 4000 + nextFence,
        processStartTimeMs: clock,
        spawnToken: `spawn-${suffix}`
      },
      now: clock
    })
    const proved = await recordStore.proveOwner({
      sessionId: STEERING_SESSION_ID,
      fence: nextFence,
      ...(expectedFence === null
        ? {
            link: {
              linkId: `link-${suffix}`,
              handle: claudeProviderHandle('provider-demo-1', null),
              origin: 'created' as const,
              mintedAtFence: nextFence,
              observedAt: clock
            }
          }
        : {}),
      now: clock
    })
    return { fence: nextFence, record: proved }
  }

  const openJournal = () =>
    SqlAgentSessionJournal.open({
      database,
      identity: {
        sessionId: STEERING_SESSION_ID,
        workspaceId: STEERING_WORKTREE_ID,
        hostId: LOCAL_EXECUTION_HOST_ID,
        agent: 'claude',
        providerHandle: claudeProviderHandle('provider-demo-1', null)
      },
      now: () => clock
    })

  const buildWorkerReportBody = (label = 'PR #1042'): AgentJournalMessageItem => {
    const run = orchDb.createRun({
      objective: `Build ${label}`,
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: STEERING_SESSION_ID
    })
    const task = orchDb.createTask({ runId: run.id, spec: `Build ${label}` })
    const dispatch = orchDb.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'worker_demo_001',
      creator: { kind: 'session', orcaSessionId: STEERING_SESSION_ID, turnSource: 'connector' },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    const message = orchDb.insertMessage({
      runId: run.id,
      from: 'worker_demo_001',
      to: `run:${run.id}`,
      subject: `${label} ready for review`,
      body: `Worker finished ${label}: all checks green.`,
      type: 'worker_done',
      payload: JSON.stringify({ taskId: task.id, dispatchId: dispatch.id, outcome: 'succeeded' }),
      senderDispatchId: dispatch.id
    })
    return structuredMailMessage({
      db: orchDb,
      mailboxHandle: `run:${run.id}`,
      dispatchId: null,
      message,
      cliCommand: 'orca',
      senderSnapshot: () => ({ name: 'worker_demo_001', agent: 'claude' }),
      followUp: undefined,
      sessionId: STEERING_SESSION_ID,
      conversationPlace: (from) => chatMailPlace(linkStore, STEERING_SESSION_ID, from)
    }).body
  }

  const buildUnrelatedItemMailBody = (itemLabel = 'item-101'): AgentJournalMessageItem => {
    const run = orchDb.createRun({
      objective: `Note on ${itemLabel}`,
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: null
    })
    const message = orchDb.insertMessage({
      runId: run.id,
      from: BOT_ITEM_MAIL_SENDER,
      to: `orca_session_id:${STEERING_SESSION_ID}`,
      subject: `Owner note on ${itemLabel}`,
      body: `Private Orca ${itemLabel}: internal roadmap detail.`,
      type: 'status',
      payload: JSON.stringify({ itemId: itemLabel }),
      orcaAuthored: 'item-mail'
    })
    return structuredMailMessage({
      db: orchDb,
      mailboxHandle: `orca_session_id:${STEERING_SESSION_ID}`,
      dispatchId: null,
      message,
      cliCommand: 'orca',
      senderSnapshot: () => ({ name: 'Orca', agent: null }),
      followUp: undefined,
      sessionId: STEERING_SESSION_ID,
      conversationPlace: (from) => chatMailPlace(linkStore, STEERING_SESSION_ID, from)
    }).body
  }

  return {
    tick,
    recordStore,
    orchDb,
    linkStore,
    mirrorPosts,
    createMirror,
    lastTurnMeta: () => folderRecord.externalConversations?.[0]?.lastTurn ?? null,
    reserveAndProve,
    openJournal,
    buildWorkerReportBody,
    buildUnrelatedItemMailBody
  }
}
