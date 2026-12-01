import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  OrchestrationWorkerApprovalEntry,
  OrchestrationWorkerApprovalsFrame
} from '../../../../shared/orchestration/orchestration-crew'
import type { WorkerApprovalPayload } from '../../../../shared/orchestration/approvals/worker-approval-payload'
import type { OrchestrationCompatibilitySshTerminal } from '../terminal-authority/orchestration-compatibility-authority'
import { TerminalIdentityReadContext } from '../../terminal/query/terminal-identity-read-context'
import { OrchestrationDb } from '../db/orchestration-db'
import { RuntimeOrchestrationSenderNames } from '../mailbox/senders/runtime-orchestration-sender-names'
import { approvalReportId } from '../workers/approvals/worker-approval-report'
import { CrewChanges } from './crew-changes'
import { subscribeOrchestrationWorkerApprovals } from './runtime-crew-read-model'

const coordinatorSession = '11111111-1111-4111-8111-111111111111'
const coordinatorParty = `orca_session_id:${coordinatorSession}`

let db: OrchestrationDb

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})

afterEach(() => {
  db.close()
})

function seedWorkerApproval(options: {
  spec: string
  approvalId: string
  savedHandle: string
  savedPaneKey: string | null
  federatedHost?: string
}) {
  const task = db.createTask({ runId: 'run_legacy_local', spec: options.spec })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: { agent: 'codex' }
  })
  db.db
    .prepare(
      'UPDATE dispatch_contexts SET creator_orca_session_id = ?, assignee_handle = ?, assignee_pane_key = ? WHERE id = ?'
    )
    .run(coordinatorSession, options.savedHandle, options.savedPaneKey, dispatch.id)
  if (options.federatedHost) {
    db.db
      .prepare(
        `INSERT INTO federated_dispatches (dispatch_id, environment_id, environment_name, peer_fingerprint)
         VALUES (?, ?, ?, ?)`
      )
      .run(dispatch.id, 'env_remote_1', options.federatedHost, 'fp_remote_1')
  }
  const approval: WorkerApprovalPayload = {
    v: 1,
    approvalId: options.approvalId,
    state: 'open',
    worker: { handle: options.savedHandle, dispatchId: dispatch.id, taskId: task.id },
    summary: { title: 'Run shell command', detail: 'echo ok', reason: null },
    allowedActions: ['allow', 'deny']
  }
  db.db
    .prepare(
      `INSERT INTO messages (id, run_id, from_handle, to_handle, subject, body, type, payload)
       VALUES (?, 'run_legacy_local', ?, ?, 'Approval needed', 'Allow?', 'escalation', ?)`
    )
    .run(
      approvalReportId(dispatch.id, options.approvalId, 'open'),
      `dispatch:${dispatch.id}`,
      coordinatorParty,
      JSON.stringify({ approval })
    )
  return dispatch.id
}

describe('subscribeOrchestrationWorkerApprovals dispatch targets', () => {
  it('opens replaced/exited terminal workers via dispatch, omits federated openTarget, and never calls getTerminalPaneKey', () => {
    const localDispatchId = seedWorkerApproval({
      spec: 'Run tests in terminal',
      approvalId: 'apr_local_1',
      savedHandle: 'term_old_replaced',
      savedPaneKey: 'tab-1:leaf-1'
    })
    const remoteDispatchId = seedWorkerApproval({
      spec: 'Build on remote host',
      approvalId: 'apr_remote_1',
      savedHandle: 'term_remote_1',
      savedPaneKey: null,
      federatedHost: 'remote-box'
    })

    const getTerminalPaneKey = vi.fn<() => string | null>(() => 'tab-1:leaf-1')
    const orchestrationSenderNames = new RuntimeOrchestrationSenderNames({
      getDb: () => db,
      getHandleRecord: () => undefined,
      getPtyAgents: () => undefined,
      getTerminalPaneKey,
      getWorkspaceSession: () => null,
      getStore: () => null,
      getAgentStatusSnapshotForPane: () => undefined,
      getTrackedTitle: () => null
    })
    const orchestrationDbChanges = new CrewChanges()
    const runtime = {
      getCrewReadModelHost: () => ({
        getOrchestrationDb: () => db,
        runtimeId: 'rt_test_1',
        orchestrationDbChanges,
        orchestrationSenderNames,
        openTerminalIdentityRead: () => ({ getTerminalPaneKey })
      })
    }

    const frames: OrchestrationWorkerApprovalsFrame[] = []
    const stop = subscribeOrchestrationWorkerApprovals(runtime, coordinatorParty, (frame) =>
      frames.push(frame)
    )
    stop()

    const entries: OrchestrationWorkerApprovalEntry[] = frames.flatMap((frame) =>
      frame.type === 'approval' ? [frame.entry] : []
    )
    expect(entries).toHaveLength(2)

    const localEntry = entries.find((entry) => entry.approval.approvalId === 'apr_local_1')
    expect(localEntry?.worker.openTarget).toEqual({
      kind: 'dispatch',
      address: `dispatch:${localDispatchId}`
    })
    expect(localEntry?.worker.label).toBe('Run tests in terminal')

    const remoteEntry = entries.find((entry) => entry.approval.approvalId === 'apr_remote_1')
    expect(remoteEntry?.worker.openTarget).toBeUndefined()
    expect(remoteEntry?.worker.hostLabel).toBe('remote-box')
    expect(remoteEntry?.approval.worker.dispatchId).toBe(remoteDispatchId)

    expect(getTerminalPaneKey).not.toHaveBeenCalled()
  })

  it('shares one TerminalIdentityReadContext across approval workers so SSH attachment lookups stay O(attachments)', () => {
    const approvalCount = 20
    const sshAttachmentCount = 50
    const handleRecords = new Map<
      string,
      { worktreeId: string; tabId: string; ptyId: string | null }
    >()
    for (let i = 0; i < approvalCount; i += 1) {
      const handle = `term_worker_${i}`
      handleRecords.set(handle, { worktreeId: 'wt_1', tabId: `tab_${i}`, ptyId: null })
      seedWorkerApproval({
        spec: `Run check ${i}`,
        approvalId: `apr_batch_${i}`,
        savedHandle: handle,
        savedPaneKey: null
      })
    }

    let sshAttachmentVisits = 0
    const sshTerminals = new Map<string, OrchestrationCompatibilitySshTerminal>()
    for (let i = 0; i < sshAttachmentCount; i += 1) {
      sshTerminals.set(`ssh_${i}`, {
        handle: `term_worker_${i}`,
        paneKey: `tab_${i}:leaf_${i}`
      })
    }
    const countedSshTerminals: ReadonlyMap<string, OrchestrationCompatibilitySshTerminal> = {
      get size() {
        return sshTerminals.size
      },
      get: (key) => sshTerminals.get(key),
      has: (key) => sshTerminals.has(key),
      forEach: (callback) => {
        for (const [key, value] of sshTerminals) {
          sshAttachmentVisits += 1
          callback(value, key, countedSshTerminals)
        }
      },
      *entries(): MapIterator<[string, OrchestrationCompatibilitySshTerminal]> {
        for (const entry of sshTerminals.entries()) {
          sshAttachmentVisits += 1
          yield entry
        }
        return undefined
      },
      *keys(): MapIterator<string> {
        for (const key of sshTerminals.keys()) {
          sshAttachmentVisits += 1
          yield key
        }
        return undefined
      },
      *values(): MapIterator<OrchestrationCompatibilitySshTerminal> {
        for (const value of sshTerminals.values()) {
          sshAttachmentVisits += 1
          yield value
        }
        return undefined
      },
      [Symbol.iterator]() {
        return this.entries()
      }
    }

    const lookupSshTerminal = (
      handle: string,
      context?: TerminalIdentityReadContext
    ): OrchestrationCompatibilitySshTerminal | null => {
      if (context) {
        for (const id of context.sshAttachmentIds(handle)) {
          const terminal = sshTerminals.get(id)
          if (terminal?.handle === handle) {
            return terminal
          }
        }
        return null
      }
      for (const [, terminal] of countedSshTerminals) {
        if (terminal.handle === handle) {
          return terminal
        }
      }
      return null
    }

    const uncontextedGetTerminalPaneKey = vi.fn<(handle: string) => string | null>(
      (handle) => lookupSshTerminal(handle)?.paneKey ?? null
    )
    const uncontextedGetProcessIncarnation = vi.fn<(handle: string) => string | null>(
      (handle) => lookupSshTerminal(handle)?.processIncarnation ?? null
    )
    const uncontextedGetHostScope = vi.fn<(handle: string) => string | null>((handle) =>
      lookupSshTerminal(handle) ? JSON.stringify({ kind: 'ssh' }) : null
    )
    let paneKeyLookups = 0
    let processIncarnationLookups = 0
    let hostScopeLookups = 0
    const openTerminalIdentityRead = vi.fn(() => {
      const context = new TerminalIdentityReadContext({
        handles: new Map(),
        reverse: new Map(),
        leaves: new Map(),
        ptys: new Map(),
        sshTerminals: countedSshTerminals,
        capturePaneOf: () => () => ({ tabId: null, paneKey: null, recordedAtGraphSequence: 0 })
      })
      return {
        getTerminalPaneKey: (handle: string) => {
          paneKeyLookups += 1
          return lookupSshTerminal(handle, context)?.paneKey ?? null
        },
        getProcessIncarnation: (handle: string) => {
          processIncarnationLookups += 1
          return lookupSshTerminal(handle, context)?.processIncarnation ?? null
        },
        getHostScope: (handle: string) => {
          hostScopeLookups += 1
          return lookupSshTerminal(handle, context) ? JSON.stringify({ kind: 'ssh' }) : null
        }
      }
    })

    const orchestrationSenderNames = new RuntimeOrchestrationSenderNames({
      getDb: () => db,
      getHandleRecord: (handle) => handleRecords.get(handle),
      getPtyAgents: () => undefined,
      getTerminalPaneKey: uncontextedGetTerminalPaneKey,
      getProcessIncarnation: uncontextedGetProcessIncarnation,
      getHostScope: uncontextedGetHostScope,
      getWorkspaceSession: () => null,
      getStore: () => null,
      getAgentStatusSnapshotForPane: () => undefined,
      getTrackedTitle: () => null
    })
    const orchestrationDbChanges = new CrewChanges()
    const runtime = {
      getCrewReadModelHost: () => ({
        getOrchestrationDb: () => db,
        runtimeId: 'rt_test_1',
        orchestrationDbChanges,
        orchestrationSenderNames,
        openTerminalIdentityRead
      })
    }

    const frames: OrchestrationWorkerApprovalsFrame[] = []
    const stop = subscribeOrchestrationWorkerApprovals(runtime, coordinatorParty, (frame) =>
      frames.push(frame)
    )
    stop()

    const entries: OrchestrationWorkerApprovalEntry[] = frames.flatMap((frame) =>
      frame.type === 'approval' ? [frame.entry] : []
    )
    expect(entries).toHaveLength(approvalCount)
    expect(openTerminalIdentityRead).toHaveBeenCalledTimes(1)
    expect(paneKeyLookups).toBe(approvalCount)
    expect(processIncarnationLookups).toBe(approvalCount)
    expect(hostScopeLookups).toBe(approvalCount)
    expect(uncontextedGetTerminalPaneKey).not.toHaveBeenCalled()
    expect(uncontextedGetProcessIncarnation).not.toHaveBeenCalled()
    expect(uncontextedGetHostScope).not.toHaveBeenCalled()
    expect(sshAttachmentVisits).toBe(sshAttachmentCount)
  })
})
