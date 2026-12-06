import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { monitorFederatedSetup } from '../../legacy-remote/federation-setup'
import { bindCoordinatorMutationPayload } from '../reports/dispatch-message-binding'
import {
  QUIET_WAIT_NOTICE_AFTER_MS,
  QUIET_WAIT_REPORT_COVERS_MS,
  quietWaitNoticeId
} from './worker-quiet-wait-notice'
import {
  HANDLE,
  PANE,
  QuietWaitHost,
  TURN_END,
  TURN_START,
  heldRow,
  leadWorkingRow
} from './worker-quiet-wait.test-fixture'

const REMOTE = 'ctx_remote'
const GRACE_END = TURN_END + QUIET_WAIT_NOTICE_AFTER_MS
const LATEST = TURN_END + QUIET_WAIT_REPORT_COVERS_MS
const SILENT = 'It sent you no report on this task before that.'
const sqlTime = (at: number) => new Date(at).toISOString().replace('T', ' ').slice(0, 19)

describe('a paired server’s worker whose turn ends in a background wait', () => {
  let host: QuietWaitHost

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(TURN_START)
    host = new QuietWaitHost()
    host.db.db
      .prepare(
        `INSERT INTO remote_dispatch_attachments (
           dispatch_id, home_run_id, task_id, home_peer_fingerprint, runtime_epoch,
           pane_key, process_incarnation, state, depth
         ) VALUES (?, 'run_home', 'task_home', 'peer', 'epoch', ?, 'incarnation_1', 'ready', 1)`
      )
      .run(REMOTE, PANE)
    // The pane runs the paired worker: no local Dispatch claims it.
    host.db.completeDispatch(host.dispatchId)
  })

  afterEach(() => {
    host.close()
    vi.useRealTimers()
  })

  function silentTurn(): void {
    const orca = host.startOrca()
    host.post(orca, leadWorkingRow(TURN_START), { from: 'done', to: 'working' })
    vi.setSystemTime(TURN_END)
    host.post(orca, heldRow(TURN_END))
  }

  /** The quiet-wait notice relayed home, if any. */
  const notice = (): string | undefined => {
    const row = host.db.db
      .prepare(
        'SELECT payload FROM federation_relay_items WHERE dispatch_id = ? AND message_id = ?'
      )
      .get(REMOTE, quietWaitNoticeId(REMOTE, TURN_END))
    return typeof row?.payload === 'string' ? String(JSON.parse(row.payload).body) : undefined
  }

  /** The setup-failed status Orca relays home for a start-immediately worker, from its producer. */
  async function setupFails(): Promise<void> {
    monitorFederatedSetup({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: setup monitoring reads only these two methods.
      runtime: {
        waitForSetupTerminalCompletion: async () => ({ exitCode: 1 }),
        notifyMessageArrived: () => {}
      } as unknown as OrcaRuntimeService,
      db: host.db,
      dispatchId: REMOTE,
      worktreeId: 'repo::/w',
      terminalHandle: HANDLE,
      setup: {
        requested: 'run',
        effective: 'run',
        source: 'repo',
        hookFound: true,
        startupPolicy: 'start-immediately',
        state: 'running'
      },
      effects: [
        { kind: 'setup', action: 'run', state: 'running' },
        { kind: 'terminal', role: 'setup', id: 'term_setup' }
      ]
    })
    await vi.waitFor(() => expect(relayedKinds()).toContain('status'))
  }

  /** A worker's own `send`, enveloped as `sendRemoteMessage` relays it. */
  function workerRelays(payload: string): void {
    host.db.enqueueFederationRelay({
      dispatchId: REMOTE,
      direction: 'to_home',
      kind: 'status',
      payload
    })
  }

  const relayedKinds = () =>
    host.db.db
      .prepare('SELECT kind FROM federation_relay_items WHERE dispatch_id = ?')
      .all(REMOTE)
      .map((row) => String(row.kind))

  /** SQLite stamps the real clock; these relay items were sent at the turn end. */
  function stampRelaysAt(at: number): void {
    host.db.db
      .prepare('UPDATE federation_relay_items SET created_at = ? WHERE dispatch_id = ?')
      .run(sqlTime(at), REMOTE)
  }

  it('relays one notice to its Run home, across a restart', async () => {
    silentTurn()
    host.advanceTo(GRACE_END)
    await host.restart({ [PANE]: heldRow(TURN_END) }, 'incarnation_1')
    host.advanceTo(GRACE_END + 10 * 60_000)
    const relayed = host.db.db
      .prepare('SELECT message_id, payload FROM federation_relay_items WHERE dispatch_id = ?')
      .all(REMOTE)
    expect(relayed).toEqual([
      {
        message_id: quietWaitNoticeId(REMOTE, TURN_END),
        payload: expect.stringContaining('went quiet waiting on its background task')
      }
    ])
    expect(host.quietNotices()).toEqual([])
  })

  it('does not take Orca’s setup-failed status for the worker’s report', async () => {
    silentTurn()
    await setupFails()
    stampRelaysAt(TURN_END)
    host.advanceTo(GRACE_END - 1)
    expect(notice()).toBeUndefined()
    host.advanceTo(GRACE_END)
    expect(notice()).toContain(SILENT)
  })

  it('delays the notice by a report the worker relayed home, beside a setup failure', async () => {
    silentTurn()
    await setupFails()
    workerRelays(
      JSON.stringify({
        from: HANDLE,
        subject: 'Soak running.',
        body: 'Soak running; I will report when it ends.',
        type: 'status',
        priority: 'normal',
        threadId: null,
        payload: bindCoordinatorMutationPayload('status', undefined, REMOTE)
      })
    )
    stampRelaysAt(TURN_END)
    host.advanceTo(LATEST - 1)
    expect(notice()).toBeUndefined()
    host.advanceTo(LATEST)
    expect(notice()).toContain(
      `Its last report to you before that was at ${new Date(TURN_END).toISOString()}.`
    )
  })

  it.each([
    ['an unreadable envelope', 'not json'],
    ['an unreadable inner payload', JSON.stringify({ from: `dispatch:${REMOTE}`, payload: '{' })],
    [
      'a setup state in the worker’s own payload',
      JSON.stringify({ from: HANDLE, payload: JSON.stringify({ setupState: 'failed' }) })
    ]
  ])('counts %s as a report', (_name, payload) => {
    silentTurn()
    workerRelays(payload)
    stampRelaysAt(TURN_END)
    host.advanceTo(GRACE_END)
    expect(notice()).toBeUndefined()
    host.advanceTo(LATEST)
    expect(notice()).toBeDefined()
  })

  it('holds the notice while a helper the paired worker started is open', () => {
    silentTurn()
    const helper = host.db.createDispatchContext({
      taskId: host.db.createTask({ spec: 'helper', runId: host.runId }).id,
      assigneeHandle: 'term_helper',
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER
    }).id
    // Imported here with the paired worker's Dispatch as its creator.
    host.db.db
      .prepare('UPDATE dispatch_contexts SET creator_dispatch_id = ? WHERE id = ?')
      .run(REMOTE, helper)
    expect(host.db.hasOpenHelperDispatch(REMOTE)).toBe(true)
    host.advanceTo(TURN_END + 60 * 60_000)
    expect(notice()).toBeUndefined()
    host.db.completeDispatch(helper)
    host.advanceTo(TURN_END + 65 * 60_000)
    expect(notice()).toContain(SILENT)
  })
})
