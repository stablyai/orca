import { createHash } from 'node:crypto'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { AgentSenderPublication } from '#shared/orchestration/mailbox/agent-sender-associations'
import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecordReader } from '../orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../orchestration/db/orchestration-db'
import { TerminalIdentitySource } from '../terminal/identity/terminal-identity-source'
import { readIssuedTerminalHandles } from '../terminal/identity/terminal-issued-handle-reader'
import {
  EMPTY_TAIL_LINE_RING,
  EMPTY_TRANSCRIPT_LINE_RING
} from '../terminal/output/tail/terminal-line-ring'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../terminal/records/runtime-terminal-state-records'
import type { AgentSenderPrincipal } from './agent-sender-principals'
import { RuntimeAgentSenderAssociations } from './runtime-agent-sender-associations'
import type { Dependencies } from './runtime-agent-sender-dependencies'

export const WORKTREE_A = 'repo-a::/wt-a'
export const WORKTREE_B = 'repo-b::/wt-b'
export const TAB_A = 'tab-a'
export const LEAF_A = '11111111-1111-4111-8111-111111111111'
export const PANE_KEY_A = `${TAB_A}:${LEAF_A}`
export const HANDLE_A = 'term_worker_a'
export const PTY_ID_A = 'pty-a'
export const INCARNATION_ID_A = 'inc-a'
export const PROCESS_INCARNATION_A = `${PTY_ID_A}:${INCARNATION_ID_A}`
export const LAUNCH_TOKEN_A = 'launch-token-a'
export const LAUNCH_TOKEN_HASH_A = createHash('sha256').update(LAUNCH_TOKEN_A).digest('hex')
export const HOST_SCOPE_LOCAL = JSON.stringify({ kind: 'local', hostId: 'local' })

export function createPtyRecord(
  ptyId: string,
  worktreeId: string,
  incarnationId: string | null
): RuntimePtyWorktreeRecord {
  return {
    ptyId,
    incarnationId,
    worktreeId,
    connectionId: null,
    runtimeSessionOwned: false,
    isWsl: null,
    wslDistro: null,
    launchConfig: null,
    launchToken: null,
    launchIncarnationId: null,
    launchAgent: null,
    launchCommandAgent: null,
    agentSessionOwners: [],
    foregroundAgent: null,
    connected: true,
    disconnectedAt: null,
    lastExitCode: null,
    lastExitCause: null,
    lastAgentStatus: null,
    lastAgentStatusObservedLive: false,
    lastAgentStatusStartedAtEpochMs: null,
    lastAgentStatusRichInvalidatedAtEpochMs: null,
    lastOscTitle: null,
    lastOscTitleAt: null,
    lastOscTitleEpochMs: null,
    managementTitle: null,
    managementTitleAt: null,
    controllerTitle: null,
    title: null,
    titleUpdatedAt: null,
    lastOutputAt: null,
    tailBuffer: EMPTY_TAIL_LINE_RING,
    tailTranscriptBuffer: EMPTY_TRANSCRIPT_LINE_RING,
    tailTranscriptChars: 0,
    tailPartialLine: '',
    tailPendingAnsi: '',
    tailRedrawCursor: null,
    tailTruncated: false,
    tailLinesTotal: 0,
    tailCutLineNumbers: [],
    tailPartialLineCutRanges: [],
    tailPreview: null,
    waitBlockedAt: null
  }
}

export function createLeafRecord(
  tabId: string,
  leafId: string,
  worktreeId: string,
  ptyId: string | null
): RuntimeLeafRecord {
  return {
    tabId,
    worktreeId,
    leafId,
    paneRuntimeId: 1,
    ptyId,
    paneTitle: null,
    paneTitleUpdatedAt: 0,
    title: null,
    ptyGeneration: 0,
    connected: true,
    writable: true,
    lastOutputAt: null,
    lastExitCode: null,
    lastExitCause: null,
    tailBuffer: EMPTY_TAIL_LINE_RING,
    tailTranscriptBuffer: EMPTY_TRANSCRIPT_LINE_RING,
    tailTranscriptChars: 0,
    tailPartialLine: '',
    tailPendingAnsi: '',
    tailRedrawCursor: null,
    tailTruncated: false,
    tailLinesTotal: 0,
    tailCutLineNumbers: [],
    tailPartialLineCutRanges: [],
    tailPreview: null,
    waitBlockedAt: null,
    lastAgentStatus: null,
    lastAgentStatusObservedLive: false,
    lastOscTitle: null,
    lastOscTitleAt: null
  }
}

type StoredChat = {
  sessionId: string
  workspaceId: string
  visible: boolean
  clearedTo?: string
}

function toConversationView(chat: StoredChat): AgentSessionConversationView {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: agent-sender chat reads inspect only sessionId, location, and conversationCommand.
  return {
    sessionId: chat.sessionId,
    location: { executionHostId: LOCAL_EXECUTION_HOST_ID, workspaceId: chat.workspaceId },
    conversationCommand: chat.clearedTo
      ? {
          command: 'clear' as const,
          phase: 'committed' as const,
          replacementSessionId: chat.clearedTo
        }
      : undefined
  } as unknown as AgentSessionConversationView
}

function createChatStore() {
  const chats = new Map<string, StoredChat>()
  let revision = 0
  const listRecords = () => [...chats.values()].map(toConversationView)
  const reader: AgentSessionRecordReader = {
    getRecord: (id) => {
      const chat = chats.get(id)
      return chat ? toConversationView(chat) : null
    },
    listRecords,
    listVisibleSessionIds: () =>
      [...chats.values()].filter((chat) => chat.visible).map((chat) => chat.sessionId),
    listClearedFrom: (sessionId) =>
      [...chats.values()]
        .filter((chat) => chat.clearedTo === sessionId)
        .map((chat) => chat.sessionId),
    senderIdentityRevision: () => revision
  }
  return {
    reader,
    upsert(chat: StoredChat) {
      chats.set(chat.sessionId, chat)
      revision++
    },
    remove(sessionId: string) {
      chats.delete(sessionId)
      revision++
    }
  }
}

export function normalizePublication(publication: AgentSenderPublication) {
  const { revision: _revision, ...content } = publication
  return content
}

export function createHarness() {
  const identity = new TerminalIdentitySource(() => {})
  const chats = createChatStore()
  let db: OrchestrationDb | null = null
  let pairing = 0
  let peerFingerprint: string | undefined = 'peer-fp-1'
  let failPrincipal = false
  const principalsByEnv = new Map<string, AgentSenderPrincipal>([
    ['env-remote-1', { peerFingerprint: 'env-peer-1', homePeerFingerprint: 'home-peer-1' }]
  ])

  const handleReads = readIssuedTerminalHandles({
    leafHandle: (leaf) => identity.leafHandles.get(`${leaf.tabId}\0${leaf.leafId}`),
    ptyHandles: () => identity.reverse,
    incarnations: () => identity.incarnations,
    ptys: () => identity.ptys,
    handles: () => identity.handles,
    runtimeId: () => 'runtime-test',
    rendererGraphEpoch: () => identity.rendererGraphEpoch
  })

  const baseDeps = (withRevision: boolean): Dependencies => ({
    getDb: () => db,
    getLeaves: () => identity.leaves.values(),
    getPtys: () => identity.ptys.values(),
    paneOf: (pty) => ({
      tabId: pty.tabId ?? null,
      paneKey: pty.paneKey ?? null,
      recordedAtGraphSequence: pty.surfaceRecordedAtGraphSequence ?? 0
    }),
    makePaneKey: (leaf) => `${leaf.tabId}:${leaf.leafId}`,
    getWorktreeId: () => null,
    getHandleForPaneKey: () => null,
    getPaneKey: () => null,
    getDispatchAuthority: () => null,
    getAgentStatusSnapshot: () => [],
    getAgentStatusForPaneKey: () => [],
    getSessionRecords: () => chats.reader,
    hasPublishedScope: (id) => id === WORKTREE_A || id === WORKTREE_B,
    ...handleReads,
    ...(withRevision ? { terminalIdentityRevision: () => identity.revision } : {}),
    peerFingerprint: () => peerFingerprint,
    pairingGeneration: () => pairing,
    principal: (envId) => {
      if (failPrincipal) {
        return Promise.reject(new Error('principal store unavailable'))
      }
      return principalsByEnv.get(envId)
    }
  })

  const cached = new RuntimeAgentSenderAssociations(baseDeps(true))

  const recomputeFresh = async (worktreeIds: string[]) => {
    const fresh = new RuntimeAgentSenderAssociations(baseDeps(false))
    return fresh.withPreparedPublication(() => {
      const scope = fresh.buildForFramePass()
      return {
        current: normalizePublication(fresh.publisher.current()),
        byWorktree: Object.fromEntries(
          worktreeIds.map((id) => [id, normalizePublication(scope(id))])
        )
      }
    })
  }

  const readCached = async (worktreeIds: string[]) =>
    cached.withPreparedPublication(() => {
      const scope = cached.buildForFramePass()
      return {
        current: normalizePublication(cached.publisher.current()),
        byWorktree: Object.fromEntries(
          worktreeIds.map((id) => [id, normalizePublication(scope(id))])
        )
      }
    })

  return {
    identity,
    chats,
    cached,
    principalsByEnv,
    setDb: (next: OrchestrationDb | null) => {
      db = next
    },
    bumpPairing: () => {
      pairing++
    },
    setPeerFingerprint: (next: string | undefined) => {
      peerFingerprint = next
    },
    setFailPrincipal: (next: boolean) => {
      failPrincipal = next
    },
    readCached,
    recomputeFresh
  }
}
