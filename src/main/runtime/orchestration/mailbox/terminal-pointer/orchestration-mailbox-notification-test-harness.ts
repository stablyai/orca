import { settledWriteStub } from '../../../../providers/testing/settled-pty-write-stub'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import { createHookListenerState } from '#shared/agent-hook-listener/listener-state'
import { normalizeHookPayload } from '#shared/agent-hook-listener/normalization/normalize-hook-payload'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type Database from '../../../../sqlite/sync-database'
import { OrcaRuntimeService } from '../../../orca-runtime'
import type { SleptPaneResume } from '../routing/slept-pane-resume'
import type {
  RestoredPane,
  RestoredPaneTrigger
} from '../../../terminal/recovery/restored-pane-start'
import { OrchestrationDb } from '../../db/orchestration-db'
import type { RuntimeStore } from '../../../construction/runtime-store-contract'
import type { AgentStatusStoreView } from '../../../sidebar-inputs/workspace-facts/workspace-activity-facts-producer'
import { MAILBOX_REPO, mailboxLayoutStore } from './orchestration-mailbox-layout-store.test-fixture'
import {
  bindPaneFirst,
  registerBoundPty
} from '../../../terminal/layout/bind-first-pane.test-fixture'
import { publishHeadlessRuntimeGraph } from '../../../session-graph/headless-runtime-graph'

export const TAB_ID = '11111111-1111-4111-8111-111111111111'
export const LEAF_ID = '22222222-2222-4222-8222-222222222222'
export const PANE_KEY = `${TAB_ID}:${LEAF_ID}`
export const PTY_ID = 'pty-mailbox'
export const TERMINAL_HANDLE = 'term_mailbox_consistency'
export const SECOND_TAB_ID = '33333333-3333-4333-8333-333333333333'
export const SECOND_LEAF_ID = '44444444-4444-4444-8444-444444444444'
export const SECOND_PANE_KEY = `${SECOND_TAB_ID}:${SECOND_LEAF_ID}`
export const SECOND_PTY_ID = 'pty-mailbox-second'
export const SECOND_TERMINAL_HANDLE = 'term_mailbox_consistency_second'
export const SECOND_LAUNCH_TOKEN = 'mailbox-consistency-second-launch'
export const WORKTREE_ID = 'repo-mailbox::/tmp/mailbox'
export const LAUNCH_TOKEN = 'mailbox-consistency-launch'
export const temporaryDirectories: string[] = []

export function createDatabase(prefix: string): OrchestrationDb {
  const directory = mkdtempSync(join(tmpdir(), prefix))
  temporaryDirectories.push(directory)
  return new OrchestrationDb(join(directory, 'orchestration.db'))
}

export function sqliteFor(db: OrchestrationDb): Database.Database {
  return db.db
}

/** `rebind` then run-uses it, so the pane keeps only the new Run. */
export function createBoundRun(
  db: OrchestrationDb,
  objective: string,
  options: { rebind?: boolean } = {}
) {
  const run = db.runs.createRun({
    objective,
    coordinatorHandle: TERMINAL_HANDLE,
    coordinatorPaneKey: PANE_KEY
  })
  return options.rebind
    ? db.runBindings.bindRun({
        runId: run.id,
        coordinatorHandle: TERMINAL_HANDLE,
        coordinatorPaneKey: PANE_KEY
      })!
    : run
}

export function insertDirectRunMessage(db: OrchestrationDb, runId: string, subject: string) {
  const message = db.messages.insertMessage({
    from: 'term_worker',
    to: TERMINAL_HANDLE,
    subject,
    type: 'status',
    runId,
    deliveryContract: 'current_delivery'
  })
  sqliteFor(db)
    .prepare('UPDATE messages SET to_handle = ? WHERE id = ?')
    .run(TERMINAL_HANDLE, message.id)
  return db.inbox.getMessageById(message.id)!
}

class MailboxRuntime extends OrcaRuntimeService {
  /** Stands in for the process main spawns into a restored pane: resolves to the started terminal. */
  startRestoredPane:
    | ((pane: RestoredPane, trigger: RestoredPaneTrigger) => Promise<string>)
    | null = null

  get idleEvidenceSource() {
    return this.parts.agents.tuiIdleEvidenceSource
  }

  get restartResume() {
    return this.parts.recovery.terminalWorkerRestartResume
  }

  constructor(...args: ConstructorParameters<typeof OrcaRuntimeService>) {
    super(...args)
    // The fixture repo's one checkout, as Git would list it: main's real starts resolve it.
    this.parts.catalog.repoScans.readCatalog = async () => {
      const checkout = {
        head: 'HEAD',
        branch: 'refs/heads/main',
        isBare: false,
        isMainWorktree: true
      }
      return { ok: true, worktrees: [{ path: MAILBOX_REPO.path, ...checkout }] }
    }
    const terminals = this.parts.restoredPanes['terminals']
    const start = terminals.start.bind(terminals)
    terminals.start = async (pane, startup, trigger) =>
      this.startRestoredPane
        ? { id: await this.startRestoredPane(pane, trigger) }
        : start(pane, startup, trigger)
  }

  /** The one resume every slept-pane wake takes. */
  resumeSleptPaneForTest(
    worktreeId: string,
    paneKey: string,
    opts: SleptPaneResume
  ): Promise<boolean> {
    return this.parts.resume.sleptAgentWakes['host'].resumer.resume(worktreeId, paneKey, opts)
  }
}

export type MailboxNotificationHarness = {
  runtime: MailboxRuntime
  write: ReturnType<typeof vi.fn>
  requestRepaint: ReturnType<typeof vi.fn>
}

export async function createRuntime(
  db: OrchestrationDb | null,
  options: {
    connectionId?: string
    isWsl?: boolean
    /** A headless serve: no window, only the empty headless graph. */
    headless?: boolean
    getAgentStatusSnapshot?: () => AgentStatusIpcPayload[]
    getAgentStatusSnapshotForPane?: (paneKey: string) => AgentStatusIpcPayload[]
    getPublicAgentStatusSnapshotForPane?: (paneKey: string) => AgentStatusIpcPayload[]
    checkHookAgentPresence?: (paneKey: string) => Promise<'live' | 'unverifiable' | 'exited' | null>
    /** A real hook server's bindings, for the pane agent and presence facts the options above stub. */
    agentHookDeps?: Partial<NonNullable<ConstructorParameters<typeof OrcaRuntimeService>[2]>>
    launchAgent?: TuiAgent | null
    foregroundProcess?: string | (() => Promise<string | null>)
    /** The owner's fresh process-table name, which Command Code's mail needs. */
    confirmForegroundProcess?: () => Promise<string | null>
    /** A host that observes its panes' foregrounds: what it sees in front of every pane. */
    foregroundObservation?: { foregroundKind: 'shell' | 'non-shell'; processName: string | null }
    size?: { cols: number; rows: number }
    /** A restart of that runtime's host: its saved session, no running terminal, no window. */
    restartOf?: MailboxRuntime
  } = {}
): Promise<MailboxNotificationHarness> {
  const restartedStore: RuntimeStore | null = options.restartOf?.parts.host.store ?? null
  const runtime = new MailboxRuntime(restartedStore ?? mailboxLayoutStore(), undefined, {
    getAgentStatusSnapshot: options.getAgentStatusSnapshot,
    getAgentStatusSnapshotForPane: options.getAgentStatusSnapshotForPane,
    getPublicAgentStatusSnapshotForPane: options.getPublicAgentStatusSnapshotForPane,
    checkHookAgentPresence: options.checkHookAgentPresence,
    attestAgentHookCompatibilityAuthority: ({ paneKey }) =>
      paneKey === PANE_KEY || paneKey.startsWith(`${SECOND_TAB_ID}:`)
        ? { paneKey, source: 'current_hook' }
        : null,
    ...options.agentHookDeps
  })
  const write = vi.fn(() => true)
  const requestRepaint = vi.fn(async (_ptyId: string) => true)
  const size = options.size
  const foregroundProcess = options.foregroundProcess
  const observation = options.foregroundObservation
  if (db) {
    runtime.parts.crew.setOrchestrationDb(db)
  }
  runtime.parts.ptyHost.setPtyController({
    write,
    writeWithSettlement: settledWriteStub(write),
    kill: vi.fn(),
    getForegroundProcess:
      typeof foregroundProcess === 'function'
        ? foregroundProcess
        : async () => foregroundProcess ?? null,
    ...(options.confirmForegroundProcess
      ? { confirmForegroundProcess: options.confirmForegroundProcess }
      : {}),
    ...(observation
      ? {
          supportsForegroundObservation: () => true,
          confirmShellForeground: async () => observation.foregroundKind === 'shell',
          inspectProcess: async (ptyId: string) => ({
            foregroundProcess: observation.processName,
            hasChildProcesses: observation.foregroundKind !== 'shell',
            foregroundObservation: {
              ptyId,
              ptyIncarnationId:
                runtime.parts.records.ptysById.get(ptyId)?.incarnationId ?? 'mailbox-incarnation',
              authorityGeneration: 'test',
              observationEpoch: 1,
              capturedAgeMs: 0,
              verdict: 'observed' as const,
              source: 'pty-master' as const,
              ...observation
            }
          })
        }
      : {}),
    ...(size ? { getSize: () => size } : {}),
    requestRepaint
  })
  if (options.restartOf) {
    publishHeadlessRuntimeGraph(runtime.parts.graph)
    return { runtime, write, requestRepaint }
  }
  bindPaneFirst(runtime, { worktreeId: WORKTREE_ID, tabId: TAB_ID, leafId: LEAF_ID, ptyId: PTY_ID })
  runtime.parts.registry.registerPty(
    PTY_ID,
    WORKTREE_ID,
    options.connectionId ?? null,
    {
      tabId: TAB_ID,
      leafId: LEAF_ID,
      incarnationId: 'mailbox-incarnation',
      ...(options.launchAgent === null
        ? {}
        : {
            agentLaunchAuthority: {
              launchToken: LAUNCH_TOKEN,
              launchAgent: options.launchAgent ?? 'codex'
            }
          })
    },
    options.isWsl
  )
  runtime.parts.records.registerPreAllocatedHandleForPty(PTY_ID, TERMINAL_HANDLE)
  if (options.headless) {
    publishHeadlessRuntimeGraph(runtime.parts.graph)
    return { runtime, write, requestRepaint }
  }
  runtime.parts.graph.attachWindow(1)
  await runtime.parts.graph.syncWindowGraph(1, {
    tabs: [
      {
        tabId: TAB_ID,
        worktreeId: WORKTREE_ID,
        title: 'Codex',
        activeLeafId: LEAF_ID,
        layout: null
      }
    ],
    leaves: [
      {
        tabId: TAB_ID,
        worktreeId: WORKTREE_ID,
        leafId: LEAF_ID,
        paneRuntimeId: 1,
        ptyId: PTY_ID
      }
    ],
    // mountedLeaves tells main this pane is live rather than cold-parked.
    mountedLeaves: [{ tabId: TAB_ID, leafId: LEAF_ID, paneRuntimeId: 1 }]
  })
  return { runtime, write, requestRepaint }
}

/** The hook server's row for the first pane, moved by the agent's own hook events. */
export function createPaneHookRow(agent: 'claude' | 'kimi') {
  let row: AgentStatusIpcPayload | null = null
  const listeners: Parameters<AgentStatusStoreView['subscribeStatusRowMutations']>[0][] = []
  const store: AgentStatusStoreView = {
    getStatusSnapshot: () => (row ? [row] : []),
    getStatusSnapshotForPane: (paneKey) => (row?.paneKey === paneKey ? [row] : []),
    subscribeStatusRowMutations: (listener) => {
      listeners.push(listener)
      return () => {}
    },
    subscribeStatusFreshness: () => () => {}
  }
  return {
    store,
    runtimeOptions: {
      getAgentStatusSnapshot: store.getStatusSnapshot,
      getAgentStatusSnapshotForPane: store.getStatusSnapshotForPane,
      getPublicAgentStatusSnapshotForPane: store.getStatusSnapshotForPane
    },
    hook: (eventName: string, fields: Record<string, unknown> = {}): void => {
      const normalized = normalizeHookPayload(
        createHookListenerState(),
        agent,
        {
          paneKey: PANE_KEY,
          env: `env-${agent}`,
          payload: JSON.stringify({
            hook_event_name: eventName,
            session_id: `${agent}-sess-1`,
            ...fields
          })
        },
        `env-${agent}`
      )!
      const before = row
      const receivedAt = Date.now()
      row = {
        ...normalized.payload,
        paneKey: PANE_KEY,
        worktreeId: WORKTREE_ID,
        terminalHandle: TERMINAL_HANDLE,
        connectionId: null,
        receivedAt,
        stateStartedAt: receivedAt
      }
      listeners.forEach((listener) => listener({ before, after: row }))
    }
  }
}

export async function registerSecondPane(
  runtime: OrcaRuntimeService,
  leafId = SECOND_LEAF_ID,
  includeFirstPane = true
): Promise<void> {
  registerBoundPty(runtime, SECOND_PTY_ID, WORKTREE_ID, null, {
    tabId: SECOND_TAB_ID,
    leafId,
    incarnationId: 'mailbox-second-incarnation',
    agentLaunchAuthority: { launchToken: SECOND_LAUNCH_TOKEN, launchAgent: 'codex' }
  })
  runtime.parts.records.registerPreAllocatedHandleForPty(SECOND_PTY_ID, SECOND_TERMINAL_HANDLE)
  await runtime.parts.graph.syncWindowGraph(1, {
    tabs: [
      ...(includeFirstPane
        ? [
            {
              tabId: TAB_ID,
              worktreeId: WORKTREE_ID,
              title: 'Codex',
              activeLeafId: LEAF_ID,
              layout: null
            }
          ]
        : []),
      {
        tabId: SECOND_TAB_ID,
        worktreeId: WORKTREE_ID,
        title: 'Codex',
        activeLeafId: leafId,
        layout: null
      }
    ],
    leaves: [
      ...(includeFirstPane
        ? [
            {
              tabId: TAB_ID,
              worktreeId: WORKTREE_ID,
              leafId: LEAF_ID,
              paneRuntimeId: 1,
              ptyId: PTY_ID
            }
          ]
        : []),
      {
        tabId: SECOND_TAB_ID,
        worktreeId: WORKTREE_ID,
        leafId,
        paneRuntimeId: 2,
        ptyId: SECOND_PTY_ID
      }
    ],
    mountedLeaves: [
      ...(includeFirstPane ? [{ tabId: TAB_ID, leafId: LEAF_ID, paneRuntimeId: 1 }] : []),
      { tabId: SECOND_TAB_ID, leafId, paneRuntimeId: 2 }
    ]
  })
}

export async function driveToLiveIdle(runtime: OrcaRuntimeService): Promise<void> {
  await runtime.parts.queries.listTerminals()
  runtime.parts.ingestion.onPtyData(PTY_ID, '\x1b]0;Codex done\x07', 1)
  // Await the model's write chain so the chunk is parsed.
  await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
}

export function pointerCount(write: ReturnType<typeof vi.fn>): number {
  return write.mock.calls.filter(([, payload]) => isMailboxPointer(payload)).length
}

export function isMailboxPointer(payload: unknown): boolean {
  return String(payload).includes(' orchestration check')
}
