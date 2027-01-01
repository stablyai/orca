import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { agentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { OrchestrationDb } from '../../db/orchestration-db'
import type { MirroredTabs } from './orchestration-sender-name'
import { RuntimeOrchestrationSenderNames } from './runtime-orchestration-sender-names'

const WORKTREE = 'repo_1::/tmp/wt'
const HANDLE = 'term_worker'
const TAB = 'tab_worker'
const PANE = 'tab_worker:leaf_worker'
const INCARNATION = 'rt_1:term_worker:1'
const CHAT_SESSION = testOrcaSessionId('7e3b9d15-2c4a-4f86-a0b1-5c9e2d7f3b64')
const CHAT_WORKSPACE = 'workspace-1'

let db: OrchestrationDb
let runId: string

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
  runId = db.runs.createRun({
    objective: 'fix the login button',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  }).id
})

afterEach(() => {
  setStructuredAgentSessionHost(null)
  db.close()
})

function startWorker(
  options: { handle?: string; paneKey?: string; incarnation?: string; federation?: boolean } = {}
): string {
  const task = db.tasks.createTask({ runId, spec: 'Fix the login button' })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: { agent: 'claude' },
    ...(options.federation
      ? {
          federation: {
            environmentId: 'env_1',
            environmentName: 'Mac',
            peerFingerprint: 'peer_1',
            protocolVersion: 1
          }
        }
      : {})
  })
  db.workerAuthority.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: options.handle ?? HANDLE,
    paneKey: options.paneKey ?? PANE,
    processIncarnation: options.incarnation ?? INCARNATION,
    worktreeId: WORKTREE,
    effects: [],
    setupState: 'not_applicable'
  })
  db.workerDispatches.markWorkerDispatchReady(dispatch.id)
  return dispatch.id
}

function startChatWorker(): string {
  const task = db.tasks.createTask({ runId, spec: 'Fix the login button in chat' })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: { agent: 'claude' }
  })
  db.workerAuthority.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: formatOrcaSessionAddress(CHAT_SESSION),
    paneKey: null,
    processIncarnation: null,
    worktreeId: CHAT_WORKSPACE,
    effects: [],
    setupState: 'not_applicable'
  })
  db.workerDispatches.markWorkerDispatchReady(dispatch.id)
  return dispatch.id
}

/** A chat's durable record plus its tab visibility, as the structured host serves it. */
function installChatHost(state: { retired?: boolean; background?: boolean }): void {
  const record = agentSessionConversationView(
    agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: CHAT_SESSION }))
  )
  const host = {
    deps: {
      store: {
        getConversation: (id: string) => (id === CHAT_SESSION ? record : null),
        listConversations: () => [record],
        getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [] }),
        isSessionTabRetired: () => state.retired === true,
        isSessionInBackground: () => state.background === true
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture implements the record reads sender naming uses.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
}

function chatSession(): MirroredTabs {
  return {
    unifiedTabs: {
      [CHAT_WORKSPACE]: [
        {
          contentType: 'agent-session',
          entityId: CHAT_SESSION,
          customLabel: 'Fix login',
          label: 'Claude'
        }
      ]
    }
  }
}

function mirroredSession(
  tab: { title: string; customTitle?: string | null },
  layout?: MirroredTabs['terminalLayoutsByTabId']
): MirroredTabs {
  return {
    tabsByWorktree: {
      [WORKTREE]: [
        {
          id: TAB,
          title: tab.title,
          customTitle: tab.customTitle ?? null,
          defaultTitle: 'Terminal 1'
        }
      ]
    },
    terminalLayoutsByTabId: layout
  }
}

function senderNames(
  session: () => MirroredTabs,
  trackedTitle: () => string | null = () => null,
  liveIncarnation = INCARNATION,
  handle = HANDLE
): RuntimeOrchestrationSenderNames {
  return new RuntimeOrchestrationSenderNames({
    getDb: () => db,
    getHandleRecord: (candidate) =>
      candidate === handle ? { worktreeId: WORKTREE, tabId: TAB, ptyId: 'pty_1' } : undefined,
    getPtyAgents: (ptyId) =>
      ptyId === 'pty_1'
        ? { launchAgent: 'claude', foregroundAgent: 'claude', launchToken: 'launch_1' }
        : undefined,
    getHostScope: () => null,
    getProcessIncarnation: (candidate) => (candidate === handle ? liveIncarnation : null),
    getTerminalPaneKey: (candidate) => (candidate === handle ? PANE : null),
    getWorkspaceSession: (worktreeId) =>
      worktreeId === WORKTREE || worktreeId === CHAT_WORKSPACE ? session() : null,
    getStore: () => ({ getSettings: () => ({ tabAutoGenerateTitle: false }), getBots: () => [] }),
    getAgentStatusSnapshotForPane: (paneKey) =>
      paneKey === PANE
        ? [
            {
              paneKey: PANE,
              worktreeId: WORKTREE,
              agentType: 'claude',
              receivedAt: 1,
              connectionId: null,
              launchToken: 'launch_1'
            }
          ]
        : [],
    getTrackedTitle: () => trackedTitle()
  })
}

describe('RuntimeOrchestrationSenderNames.workerGui', () => {
  it('answers explicit nulls when nothing is known about the dispatch', () => {
    const names = senderNames(() => mirroredSession({ title: 'Terminal 1' }))
    expect(names.workerGui('ctx_unknown')).toEqual({ label: null, target: null })
  })

  it('names a local worker tab as the GUI shows it and points at its terminal', () => {
    const id = startWorker()
    const names = senderNames(() =>
      mirroredSession({ title: 'Terminal 1', customTitle: 'Fix login' })
    )
    expect(names.workerGui(id)).toEqual({
      label: 'Fix login',
      target: { kind: 'terminal', handle: HANDLE }
    })
  })

  it('reflects a user or provider rename on the next read', () => {
    const id = startWorker()
    const state = { title: 'Terminal 1', customTitle: 'Fix login' as string | null }
    let tracked: string | null = null
    const names = senderNames(
      () => mirroredSession(state),
      () => tracked
    )
    expect(names.workerGui(id).label).toBe('Fix login')
    // A user rename in the tab strip.
    state.customTitle = 'Fix signup'
    expect(names.workerGui(id).label).toBe('Fix signup')
    // A provider title taking over after the user clears the tab name.
    state.customTitle = null
    tracked = 'Refactor billing'
    expect(names.workerGui(id).label).toBe('Refactor billing')
    tracked = 'Ship the release'
    expect(names.workerGui(id).label).toBe('Ship the release')
  })

  it('answers no label but keeps the target when the tab has only a synthetic title', () => {
    const id = startWorker()
    const names = senderNames(
      () => mirroredSession({ title: 'Terminal 1' }),
      () => 'claude'
    )
    expect(names.workerGui(id)).toEqual({
      label: null,
      target: { kind: 'terminal', handle: HANDLE }
    })
  })

  it('answers explicit nulls when the terminal no longer runs the dispatch process', () => {
    const incarnationMismatch = startWorker({
      handle: 'term_incarnation',
      incarnation: 'rt_1:term_incarnation:2'
    })
    const names = senderNames(
      () => mirroredSession({ title: 'Terminal 1', customTitle: 'Fix login' }),
      () => null,
      INCARNATION,
      'term_incarnation'
    )
    expect(names.workerGui(incarnationMismatch)).toEqual({ label: null, target: null })

    const paneMismatch = startWorker({ handle: 'term_pane', paneKey: 'tab_worker:leaf_other' })
    const paneNames = senderNames(
      () => mirroredSession({ title: 'Terminal 1', customTitle: 'Fix login' }),
      () => null,
      INCARNATION,
      'term_pane'
    )
    expect(paneNames.workerGui(paneMismatch)).toEqual({ label: null, target: null })
  })

  it('answers explicit nulls for a worker this Orca paired out to another server', () => {
    const id = startWorker({ federation: true })
    const names = senderNames(() =>
      mirroredSession({ title: 'Terminal 1', customTitle: 'Fix login' })
    )
    expect(names.workerGui(id)).toEqual({ label: null, target: null })
  })

  it('names a paired server worker from the attachment this host runs', () => {
    db.remoteAttachments.createRemoteDispatchAttachment({
      dispatchId: 'ctx_attached',
      taskId: 'task_attached',
      homePeerFingerprint: 'home_peer',
      protocolVersion: 1,
      runtimeEpoch: 'rt_1',
      mutationReceipt: {
        callerFingerprint: 'home_peer',
        requestId: 'req_1',
        method: 'orchestration.federationWorkerStart',
        payloadHash: 'hash_1'
      }
    })
    db.remoteAuthority.prepareRemoteAttachmentAuthority({
      dispatchId: 'ctx_attached',
      paneKey: PANE,
      processIncarnation: INCARNATION,
      worktreeId: WORKTREE,
      terminalHandle: HANDLE,
      setupState: 'not_applicable',
      effects: []
    })
    const names = senderNames(() =>
      mirroredSession({ title: 'Terminal 1', customTitle: 'Remote fix' })
    )
    expect(names.workerGui('ctx_attached')).toEqual({
      label: 'Remote fix',
      target: { kind: 'terminal', handle: HANDLE }
    })
    // Another process now owns the pane the attachment was bound to.
    const replaced = senderNames(
      () => mirroredSession({ title: 'Terminal 1', customTitle: 'Remote fix' }),
      () => null,
      'rt_1:term_worker:9'
    )
    expect(replaced.workerGui('ctx_attached')).toEqual({ label: null, target: null })
  })

  it('names a local chat and answers explicit nulls once its tab is closed', () => {
    const id = startChatWorker()
    const state = { retired: false, background: false }
    installChatHost(state)
    const names = senderNames(chatSession)
    expect(names.workerGui(id)).toEqual({
      label: 'Fix login',
      target: { kind: 'chat', sessionId: CHAT_SESSION, worktreeId: CHAT_WORKSPACE }
    })
    // Sent to the background: no tab, but the chat is still open and navigable.
    state.background = true
    expect(names.workerGui(id)).toEqual({
      label: 'Fix login',
      target: { kind: 'chat', sessionId: CHAT_SESSION, worktreeId: CHAT_WORKSPACE }
    })
    // Closed by the person: its durable record stays, the GUI has no tab or target for it.
    state.retired = true
    state.background = false
    expect(names.workerGui(id)).toEqual({ label: null, target: null })
  })

  it('reads many workers from rows the caller already read', () => {
    const id = startWorker()
    const dispatch = db.dispatches.getDispatchContextById(id)!
    const names = senderNames(() =>
      mirroredSession({ title: 'Terminal 1', customTitle: 'Fix login' })
    )
    expect(names.workerGuiMany([{ dispatch, federated: false }]).get(id)).toEqual({
      label: 'Fix login',
      target: { kind: 'terminal', handle: HANDLE }
    })
    expect(names.workerGuiMany([{ dispatch, federated: true }]).get(id)).toEqual({
      label: null,
      target: null
    })
  })
})
