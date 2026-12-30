// Fleet-scale stall fix (#51985): AgentSenderPublisher.publish previously stamped and compared every worktree
// scope eagerly on every publish even when only a few worktrees were observed/framed. Guards lazy
// scope materialization and stable revisions for unchanged observed scopes via the public API.
import { afterEach, describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { AgentSenderAssociation } from '#shared/orchestration/mailbox/agent-sender-associations'
import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecordReader } from '../orchestration/addressing/session-lineage/structured-session-lineage'
import { OrchestrationDb } from '../orchestration/db/orchestration-db'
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
import { RuntimeAgentSenderAssociations } from './runtime-agent-sender-associations'
import { AgentSenderPublisher } from './runtime-agent-sender-publication'

const openDbs: OrchestrationDb[] = []

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    db.close()
  }
})

function associationsFor(count: number, mutatingSession: string): AgentSenderAssociation[] {
  const rows: AgentSenderAssociation[] = [
    {
      identity: `orca_session_id:${mutatingSession}`,
      paneKey: `chat:${mutatingSession}`,
      worktreeId: 'wt-0',
      sessionId: mutatingSession
    }
  ]
  for (let i = 1; i < count; i += 1) {
    rows.push({
      identity: `orca_session_id:s-${i}`,
      paneKey: `chat:s-${i}`,
      worktreeId: `wt-${i}`,
      sessionId: `s-${i}`
    })
  }
  return rows
}

describe('AgentSenderPublisher lazy scope performance contract', () => {
  it('materializes unobserved scopes lazily on first read while preserving observed scope revisions', () => {
    const owned = new Set(['wt-0', 'wt-1'])
    const publisher = new AgentSenderPublisher((id) => owned.has(id))

    publisher.publish({
      associations: associationsFor(1_000, 's-0-v1'),
      principals: [],
      attachments: []
    })

    // Unobserved worktrees remain discoverable via hasScope() without being eagerly stamped.
    expect(publisher.hasScope('wt-500')).toBe(true)

    const framed0 = publisher.frame('wt-0')
    const framed1 = publisher.frame('wt-1')
    expect(framed1.revision?.revision).toBe(1)

    // Mutate only wt-0 across 5 more publishes (reaching publication revision 6).
    for (let v = 2; v <= 6; v += 1) {
      publisher.publish({
        associations: associationsFor(1_000, `s-0-v${v}`),
        principals: [],
        attachments: []
      })
    }

    // Observed unchanged worktree keeps its exact object reference and revision 1.
    expect(publisher.scope('wt-1')).toBe(framed1)
    expect(publisher.scope('wt-1').revision?.revision).toBe(1)
    // Observed mutated worktree advances to revision 6 and reports as changed.
    expect(publisher.scope('wt-0')).not.toBe(framed0)
    expect(publisher.scope('wt-0').revision?.revision).toBe(6)
    expect(publisher.changedScopes(['wt-0', 'wt-1'])).toEqual(['wt-0'])

    // Lazy contract: wt-500 was never observed until now, so its first scope() read stamps it at
    // current revision 6 (whereas eager publish() would have stamped and frozen it at revision 1).
    const lazy500 = publisher.scope('wt-500')
    expect(lazy500.revision?.revision).toBe(6)
    expect(lazy500.associations).toHaveLength(1)
    expect(lazy500.associations[0]?.sessionId).toBe('s-500')

    // Once observed, wt-500 stays stable across future unrelated publishes.
    publisher.publish({
      associations: associationsFor(1_000, 's-0-v7'),
      principals: [],
      attachments: []
    })
    expect(publisher.scope('wt-500')).toBe(lazy500)
    expect(publisher.scope('wt-500').revision?.revision).toBe(6)
  })
})

// Main-thread session-tab delivery hot path: mobile-session-tabs-delivery called
// withPreparedPublication + buildForFramePass ~200/s during status/title storms, running
// SQLite readAgentSenderGeneration and walking every live leaf/PTY even when no sender input moved.
describe('RuntimeAgentSenderAssociations unchanged-frame refresh budget', () => {
  it('runs zero SQLite generation reads and zero live-pane walks across unchanged frame passes', async () => {
    const db = new OrchestrationDb(':memory:')
    openDbs.push(db)
    const identity = new TerminalIdentitySource(() => {})
    const leaves = new Map<string, RuntimeLeafRecord>()
    for (let i = 0; i < 50; i++) {
      const tabId = `tab-${i}`
      const leafId = `${String(i + 1).padStart(8, '0')}-1111-4111-8111-111111111111`
      const worktreeId = `repo::/wt-${i}`
      const ptyId = `pty-${i}`
      const handle = `term_${i}`
      identity.createPty({
        ptyId,
        incarnationId: `inc-${i}`,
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
      } satisfies RuntimePtyWorktreeRecord)
      leaves.set(`${tabId}\0${leafId}`, {
        tabId,
        worktreeId,
        leafId,
        paneRuntimeId: i + 1,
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
      })
      identity.setHandle(handle, {
        handle,
        runtimeId: 'rt-perf',
        rendererGraphEpoch: 0,
        worktreeId,
        tabId,
        leafId,
        ptyId,
        ptyGeneration: 0
      })
      identity.bindLeaf(`${tabId}\0${leafId}`, handle)
    }
    identity.replaceLeaves(leaves)

    let chatRevision = 1
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: agent-sender chat reads inspect only sessionId and location.
    const chatRecord = {
      sessionId: 'chat-0',
      location: { executionHostId: LOCAL_EXECUTION_HOST_ID, workspaceId: 'repo::/wt-0' }
    } as unknown as AgentSessionConversationView
    const chatList = () => [chatRecord]
    const chatReader: AgentSessionRecordReader = {
      getRecord: (id) => (id === 'chat-0' ? chatRecord : null),
      listRecords: chatList,
      listVisibleSessionIds: () => ['chat-0'],
      listClearedFrom: () => [],
      senderIdentityRevision: () => chatRevision
    }
    const handleReads = readIssuedTerminalHandles({
      leafHandle: (leaf) => identity.leafHandles.get(`${leaf.tabId}\0${leaf.leafId}`),
      ptyHandles: () => identity.reverse,
      incarnations: () => identity.incarnations,
      ptys: () => identity.ptys,
      handles: () => identity.handles,
      runtimeId: () => 'rt-perf',
      rendererGraphEpoch: () => identity.rendererGraphEpoch
    })
    const senders = new RuntimeAgentSenderAssociations({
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
      getSessionRecords: () => chatReader,
      hasPublishedScope: () => true,
      ...handleReads,
      terminalIdentityRevision: () => identity.revision,
      peerFingerprint: () => 'fp-1',
      pairingGeneration: () => 1,
      principal: () => undefined
    })

    // Initial warm pass installs triggers, reads generation once, and walks leaves/ptys once.
    await senders.withPreparedPublication(() => senders.buildForFramePass()('repo::/wt-0'))
    const afterWarm = senders.workForTest()
    expect(afterWarm.generationReads).toBe(1)
    expect(afterWarm.leafVisits).toBe(50)
    expect(afterWarm.ptyVisits).toBe(50)

    // 200 consecutive frame passes, each after a graph restating the same terminals, must do zero SQLite or pane-walk work.
    for (let i = 0; i < 200; i++) {
      identity.advanceGraphSequence()
      await senders.withPreparedPublication(() => senders.buildForFramePass()('repo::/wt-0'))
    }
    const afterStorm = senders.workForTest()
    expect(afterStorm.generationReads).toBe(afterWarm.generationReads)
    expect(afterStorm.leafVisits).toBe(afterWarm.leafVisits)
    expect(afterStorm.ptyVisits).toBe(afterWarm.ptyVisits)
    expect(afterStorm.historyReads).toBe(afterWarm.historyReads)
    expect(afterStorm.chatReads).toBe(afterWarm.chatReads)

    // A chat-only revision bump refreshes chats without touching SQLite or live panes.
    chatRevision++
    await senders.withPreparedPublication(() => senders.buildForFramePass()('repo::/wt-0'))
    const afterChatChange = senders.workForTest()
    expect(afterChatChange.chatReads).toBe(afterWarm.chatReads + 1)
    expect(afterChatChange.generationReads).toBe(afterWarm.generationReads)
    expect(afterChatChange.leafVisits).toBe(afterWarm.leafVisits)
    expect(afterChatChange.ptyVisits).toBe(afterWarm.ptyVisits)
  })
})
