import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { RuntimeNotifier } from '../../../client/events/runtime-notifier-contract'
import {
  TERMINAL_INPUT_MAX_BYTES,
  TERMINAL_INPUT_TOO_LARGE_ERROR
} from '../../../../../shared/terminal/input/terminal-input'
import { RpcDispatcher } from '../../../rpc/dispatcher'
import { TERMINAL_SEND_METHODS } from '../../../rpc/methods/terminal/terminal-send-method'
import { registerBoundPty } from '../../../terminal/layout/bind-first-pane.test-fixture'
import { waitForWorkerAgentReady } from '../../../terminal/wait/launched-agent-composer-readiness'
import { wakeReusedSleptAgent } from '../../../rpc/methods/orchestration/worker/start/readiness/placed-worker-readiness'
import { reserveRetainedSessionOfRetry } from '../../db/worker-terminal/retained-session-of-retry'
import {
  createDatabase,
  createRuntime,
  driveToLiveIdle,
  LEAF_ID,
  PANE_KEY,
  PTY_ID,
  TAB_ID,
  temporaryDirectories,
  WORKTREE_ID
} from '../terminal-pointer/orchestration-mailbox-notification-test-harness'

const WOKEN_PTY_ID = 'pty-woken'
const LOCAL_HOST = JSON.stringify({ kind: 'local', hostId: 'local' })
const MOVED_TAB_ID = '55555555-5555-4555-8555-555555555555'

function graph(ptyId: string | null) {
  return {
    tabs: [
      {
        tabId: TAB_ID,
        worktreeId: WORKTREE_ID,
        title: 'Codex',
        activeLeafId: LEAF_ID,
        layout: null
      }
    ],
    leaves: [{ tabId: TAB_ID, worktreeId: WORKTREE_ID, leafId: LEAF_ID, paneRuntimeId: 1, ptyId }]
  }
}

describe('Agent-slept window pane wake', () => {
  afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('settles under the same handle once the resumed agent is idle in the pane', async () => {
    const slept = await sleptPane()
    const { runtime, handle } = slept
    const resume = vi.fn(async () => {
      registerBoundPty(runtime, WOKEN_PTY_ID, WORKTREE_ID, null, {
        tabId: TAB_ID,
        leafId: LEAF_ID,
        incarnationId: 'woken-incarnation'
      })
      slept.rows = [statusRow({ receivedAt: 2 })]
      await runtime.syncWindowGraph(1, graph(WOKEN_PTY_ID))
      runtime.onPtyData(WOKEN_PTY_ID, '\x1b]0;Codex done\x07', 1)
      await runtime.serializeMainTerminalBuffer(WOKEN_PTY_ID)
      return true
    })
    runtime.setNotifier(wakeNotifier(resume))

    const first = runtime.wakeSleptAgentHandle(handle, { timeoutMs: 5_000 })
    await vi.waitFor(() => expect(resume).toHaveBeenCalled())
    // A second act after the bind still joins the same wake rather than writing early.
    const second = runtime.wakeSleptAgentHandle(handle, { timeoutMs: 5_000 })

    await expect(first).resolves.toBe(handle)
    await expect(second).resolves.toBe(handle)
    expect(resume).toHaveBeenCalledTimes(1)
    expect(runtime.getTerminalHandleForPaneKey(PANE_KEY)).toBe(handle)
    slept.db.close()
  })

  it('wakes a reused slept agent before a worker start reads its process', async () => {
    const slept = await sleptPane()
    const { runtime, handle } = slept
    runtime.setNotifier(
      wakeNotifier(async () => {
        registerBoundPty(runtime, WOKEN_PTY_ID, WORKTREE_ID, null, {
          tabId: TAB_ID,
          leafId: LEAF_ID,
          incarnationId: 'woken-incarnation'
        })
        slept.rows = [statusRow({ receivedAt: 2 })]
        await runtime.syncWindowGraph(1, graph(WOKEN_PTY_ID))
        runtime.onPtyData(WOKEN_PTY_ID, '\x1b]0;Codex done\x07', 1)
        await runtime.serializeMainTerminalBuffer(WOKEN_PTY_ID)
        return true
      })
    )

    await waitForWorkerAgentReady(runtime, handle, {
      agent: 'codex',
      reusesTerminal: true,
      timeoutMs: 5_000
    })

    expect(runtime.getTerminalProcessIncarnation(handle)).toBe(`${WOKEN_PTY_ID}:woken-incarnation`)
    slept.db.close()
  })

  it('keeps a cursor read before the sleep reading what the resumed process prints', async () => {
    const slept = await sleptPane('one\r\ntwo\r\nthree\r\n')
    const { runtime, handle } = slept
    const beforeWake = await runtime.readTerminal(handle, {})
    const cursor = Number(beforeWake.nextCursor)
    expect(cursor).toBeGreaterThanOrEqual(3)

    registerBoundPty(runtime, WOKEN_PTY_ID, WORKTREE_ID, null, {
      tabId: TAB_ID,
      leafId: LEAF_ID,
      incarnationId: 'woken-incarnation'
    })
    slept.rows = [statusRow({ receivedAt: 2 })]
    await runtime.syncWindowGraph(1, graph(WOKEN_PTY_ID))
    runtime.onPtyData(WOKEN_PTY_ID, 'resumed\r\n', 2)

    const afterWake = await runtime.readTerminal(handle, { cursor })
    expect(afterWake.tail).toEqual(['resumed'])
    expect(afterWake.nextCursor).toBe(String(cursor + 1))
    slept.db.close()
  })

  it('keeps a pre-sleep cursor valid when the resumed spawn takes the handle before the graph', async () => {
    const slept = await sleptPane('one\r\ntwo\r\nthree\r\n')
    const { runtime, handle } = slept
    const cursor = Number((await runtime.readTerminal(handle, {})).nextCursor)

    registerBoundPty(runtime, WOKEN_PTY_ID, WORKTREE_ID, null, {
      tabId: TAB_ID,
      leafId: LEAF_ID,
      incarnationId: 'woken-incarnation'
    })
    // Spawn publication binds the pane's handle, and a status lookup re-issues it, before the graph sync.
    runtime.registerPreAllocatedHandleForPty(WOKEN_PTY_ID, handle)
    slept.rows = [statusRow({ receivedAt: 2 })]
    expect(runtime.getTerminalHandleForPaneKey(PANE_KEY)).toBe(handle)
    await runtime.syncWindowGraph(1, graph(WOKEN_PTY_ID))
    runtime.onPtyData(WOKEN_PTY_ID, 'resumed\r\n', 2)

    const afterWake = await runtime.readTerminal(handle, { cursor })
    expect(afterWake.tail).toEqual(['resumed'])
    expect(afterWake.nextCursor).toBe(String(cursor + 1))
    slept.db.close()
  })

  it.each([false, true])(
    'still answers as a slept agent after a wake and a second sleep (spawn binds first: %s)',
    async (spawnBindsFirst) => {
      const slept = await sleptPane()
      const { runtime, handle } = slept
      registerBoundPty(runtime, WOKEN_PTY_ID, WORKTREE_ID, null, {
        tabId: TAB_ID,
        leafId: LEAF_ID,
        incarnationId: 'woken-incarnation'
      })
      if (spawnBindsFirst) {
        runtime.registerPreAllocatedHandleForPty(WOKEN_PTY_ID, handle)
      }
      slept.rows = [statusRow({ receivedAt: 2 })]
      if (spawnBindsFirst) {
        expect(runtime.getTerminalHandleForPaneKey(PANE_KEY)).toBe(handle)
      }
      await runtime.syncWindowGraph(1, graph(WOKEN_PTY_ID))
      expect(runtime.getTerminalHandleForPaneKey(PANE_KEY)).toBe(handle)

      slept.rows = [statusRow({ receivedAt: 3, paneSleep: { ptyId: WOKEN_PTY_ID } })]
      const settleStop = runtime.intentionalPtyStops.mark(
        WOKEN_PTY_ID,
        'reversible',
        'woken-incarnation'
      )
      await runtime.onPtyExit(WOKEN_PTY_ID, 0, 'woken-incarnation', { providerExitObserved: true })
      settleStop(true)
      await runtime.syncWindowGraph(1, graph(null))

      // Orchestration finds a worker by the process it launched, which is the first, stopped one.
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both members are declared on OrcaRuntimeService's inheritance chain.
      const internals = runtime as unknown as {
        issuePtyHandle: (pty: unknown) => string
        ptysById: Map<string, unknown>
      }
      expect(internals.ptysById.has(PTY_ID)).toBe(true)
      internals.issuePtyHandle(internals.ptysById.get(PTY_ID))
      expect(runtime.sleptAgentHandleForPane(PANE_KEY)).toBe(handle)
      expect(runtime.getTerminalHandleForPaneKey(PANE_KEY)).toBe(handle)
      slept.db.close()
    }
  )

  it("keeps a woken agent's handle when its first, stopped process is evicted", async () => {
    const slept = await sleptPane()
    const { runtime, handle } = slept
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: declared on OrcaRuntimeService's inheritance chain.
    const internals = runtime as unknown as {
      dropDisconnectedPtyRecord: (ptyId: string) => void
      terminalIdentity: {
        setIncarnation: (
          id: string,
          record: { handle: string; incarnationId: string | null; leafKey: string }
        ) => void
      }
    }
    // A handle Orca minted for the pane's first process retains that process's incarnation.
    internals.terminalIdentity.setIncarnation(PTY_ID, {
      handle,
      incarnationId: 'mailbox-incarnation',
      leafKey: `${TAB_ID}::${LEAF_ID}`
    })
    registerBoundPty(runtime, WOKEN_PTY_ID, WORKTREE_ID, null, {
      tabId: TAB_ID,
      leafId: LEAF_ID,
      incarnationId: 'woken-incarnation'
    })
    // Production order: the spawn binds the handle and a status lookup re-issues it before the graph.
    runtime.registerPreAllocatedHandleForPty(WOKEN_PTY_ID, handle)
    slept.rows = [statusRow({ receivedAt: 2 })]
    expect(runtime.getTerminalHandleForPaneKey(PANE_KEY)).toBe(handle)
    await runtime.syncWindowGraph(1, graph(WOKEN_PTY_ID))

    // The resumed agent sleeps again, then the archive drops its first, stopped process.
    slept.rows = [statusRow({ receivedAt: 3, paneSleep: { ptyId: WOKEN_PTY_ID } })]
    const settleStop = runtime.intentionalPtyStops.mark(
      WOKEN_PTY_ID,
      'reversible',
      'woken-incarnation'
    )
    await runtime.onPtyExit(WOKEN_PTY_ID, 0, 'woken-incarnation', { providerExitObserved: true })
    settleStop(true)
    await runtime.syncWindowGraph(1, graph(null))
    internals.dropDisconnectedPtyRecord(PTY_ID)

    expect(runtime.sleptAgentHandleForPane(PANE_KEY)).toBe(handle)
    expect(runtime.getTerminalHandleForPaneKey(PANE_KEY)).toBe(handle)
    slept.db.close()
  })

  it("refuses a terminal's query reply to a slept agent without waking it", async () => {
    const slept = await sleptPane()
    const resume = vi.fn(async () => true)
    slept.runtime.setNotifier(wakeNotifier(resume))

    await expect(
      slept.runtime.sendTerminal(slept.handle, { text: '\x1b[1;1R' }, { inputKind: 'query-reply' })
    ).resolves.toMatchObject({ accepted: false, bytesWritten: 0 })
    expect(resume).not.toHaveBeenCalled()
    slept.db.close()
  })

  it('refuses terminal input it can never accept without cold-resuming the slept agent', async () => {
    const slept = await sleptPane()
    const resume = vi.fn(async () => true)
    slept.runtime.setNotifier(wakeNotifier(resume))
    const dispatcher = new RpcDispatcher({ runtime: slept.runtime, methods: TERMINAL_SEND_METHODS })
    const send = (id: string, params: Record<string, unknown>, orchestrationRequestId?: string) =>
      dispatcher.dispatch({
        id,
        authToken: 'test-auth-token',
        method: 'terminal.send',
        ...(orchestrationRequestId ? { orchestrationRequestId } : {}),
        params: { terminal: slept.handle, ...params }
      })

    const guardedCombined = await send('guarded-combined', {
      text: 'hi',
      enter: true,
      requireAgentStatus: 'sendable'
    })
    expect(guardedCombined).toMatchObject({
      ok: true,
      result: { send: { accepted: false, bytesWritten: 0 } }
    })
    const keyedGuardedCombined = await send(
      'keyed-guarded-combined',
      {
        text: 'hi',
        enter: true,
        agentPrompt: true,
        requireAgentStatus: 'sendable',
        client: { id: 'desktop-1', type: 'desktop' }
      },
      'prompt-request-0'
    )
    expect(keyedGuardedCombined).toMatchObject({
      ok: true,
      result: { send: { accepted: false, bytesWritten: 0 } }
    })
    const oversizedPrompt = await send(
      'oversized-prompt',
      {
        text: 'x'.repeat(TERMINAL_INPUT_MAX_BYTES + 1),
        enter: true,
        agentPrompt: true,
        client: { id: 'desktop-1', type: 'desktop' }
      },
      'prompt-request-1'
    )
    expect(oversizedPrompt).toMatchObject({
      ok: false,
      error: { message: TERMINAL_INPUT_TOO_LARGE_ERROR }
    })
    expect(resume).not.toHaveBeenCalled()
    slept.db.close()
  })

  it('names a slept pane by its own handle, which a copied Terminal ID wakes', async () => {
    const { db, runtime, handle } = await sleptPane()

    expect(runtime.getTerminalHandleForPaneKey(PANE_KEY)).toBe(handle)
    db.close()
  })

  it('still answers pane operations on a slept pane under its handle', async () => {
    const { db, runtime, handle } = await sleptPane()

    await expect(runtime.renameTerminal(handle, 'Renamed')).resolves.toMatchObject({
      handle,
      tabId: TAB_ID
    })
    db.close()
  })

  it("keeps naming the stopped process, so a finished worker's output and release still answer", async () => {
    const { db, runtime, handle } = await sleptPane()

    expect(runtime.getTerminalProcessIncarnation(handle)).toBe(`${PTY_ID}:mailbox-incarnation`)
    expect(runtime.getTerminalLivenessVerdict(handle)?.status).toBe('exited')
    db.close()
  })

  it('ends an exit wait as exited when the slept pane is closed', async () => {
    const { db, runtime, handle } = await sleptPane()
    const waiting = runtime.waitForTerminal(handle, { condition: 'exit', timeoutMs: 5_000 })

    await runtime.syncWindowGraph(1, { tabs: [], leaves: [] })

    await expect(waiting).resolves.toMatchObject({ handle, status: 'exited', satisfied: true })
    db.close()
  })

  it('keeps a slept pane its handle and pending exit wait across renderer reloads', async () => {
    const { db, runtime, handle } = await sleptPane()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reload path under test reads only these runtime members.
    const internals = runtime as unknown as {
      sleepingRecords: Map<string, unknown>
      issuePtyHandle: (pty: unknown) => string
      ptysById: Map<string, unknown>
      terminalIdentity: { setHandle: (handle: string, record: unknown) => void }
      handles: ReadonlyMap<string, object>
    }
    // The pane's saved sleep record, which names the handle it slept under.
    internals.sleepingRecords.set(PANE_KEY, {
      paneKey: PANE_KEY,
      agent: 'codex',
      terminalHandle: handle
    })
    const waiting = runtime.waitForTerminal(handle, { condition: 'exit', timeoutMs: 5_000 })
    const settled = vi.fn()
    void waiting.then(settled, settled)

    expect(runtime.markRendererReloading(1)).not.toBeNull()
    // A terminal listing during the reload re-issues the stopped process's handle,
    // and the reloading window first publishes no panes.
    internals.issuePtyHandle(internals.ptysById.get(PTY_ID))
    await runtime.syncWindowGraph(1, { tabs: [], leaves: [] })
    await Promise.resolve()
    await runtime.syncWindowGraph(1, graph(null))
    await Promise.resolve()
    expect(runtime.sleptAgentHandleForPane(PANE_KEY)).toBe(handle)
    expect(settled).not.toHaveBeenCalled()

    // A later reload finds the name on an earlier sleep's stopped process.
    expect(runtime.markRendererReloading(1)).not.toBeNull()
    internals.terminalIdentity.setHandle(handle, {
      ...internals.handles.get(handle),
      ptyId: 'pty-earlier-sleep'
    })
    await runtime.syncWindowGraph(1, graph(null))
    await Promise.resolve()
    expect(runtime.sleptAgentHandleForPane(PANE_KEY)).toBe(handle)
    expect(settled).not.toHaveBeenCalled()
    db.close()
  })

  it('keeps a slept agent reachable by its handle after a reload while another workspace shows', async () => {
    const slept = await sleptPane()
    saveSleepRecord(slept.runtime, slept.handle)
    const waiting = slept.runtime.waitForTerminal(slept.handle, {
      condition: 'exit',
      timeoutMs: 5_000
    })
    const settled = vi.fn()
    void waiting.then(settled, settled)

    expect(slept.runtime.markRendererReloading(1)).not.toBeNull()
    // The reloaded window shows another workspace, so it publishes none of this one's panes.
    await slept.runtime.syncWindowGraph(1, { tabs: [], leaves: [] })
    slept.runtime.markGraphReady(1)
    await Promise.resolve()

    expect(settled).not.toHaveBeenCalled()
    await expectListedThenWokenInPlace(slept)
    slept.db.close()
  })

  it('keeps an agent that slept while its tab was unmounted reachable by its handle', async () => {
    const db = createDatabase('orca-slept-wake-')
    const slept: { db: typeof db; rows: AgentStatusIpcPayload[] } = { db, rows: [] }
    const { runtime } = await createRuntime(db, { getAgentStatusSnapshotForPane: () => slept.rows })
    await driveToLiveIdle(runtime)
    // The user opens another workspace: the window unmounts the running agent's tab.
    await runtime.syncWindowGraph(1, { tabs: [], leaves: [] })
    const handle = runtime.getTerminalHandleForPaneKey(PANE_KEY)
    expect(handle).toBeTruthy()
    slept.rows = [statusRow({ receivedAt: 1, paneSleep: { ptyId: PTY_ID } })]
    const settleStop = runtime.intentionalPtyStops.mark(PTY_ID, 'reversible', 'mailbox-incarnation')
    await runtime.onPtyExit(PTY_ID, 0, 'mailbox-incarnation', { providerExitObserved: true })
    settleStop(true)
    saveSleepRecord(runtime, handle!)

    await expectListedThenWokenInPlace(Object.assign(slept, { runtime, handle: handle! }))
    db.close()
  })

  it("waits on through Agent Sleep's stop when the exit wait began while the agent was awake", async () => {
    const db = createDatabase('orca-slept-wake-')
    const rows: AgentStatusIpcPayload[] = []
    const { runtime } = await createRuntime(db, { getAgentStatusSnapshotForPane: () => rows })
    await driveToLiveIdle(runtime)
    const handle = runtime.getTerminalHandleForPaneKey(PANE_KEY)!
    const waiting = runtime.waitForTerminal(handle, { condition: 'exit', timeoutMs: 5_000 })
    const settled = vi.fn()
    void waiting.then(settled, settled)

    rows.push(statusRow({ receivedAt: 1, paneSleep: { ptyId: PTY_ID } }))
    const settleStop = runtime.intentionalPtyStops.mark(PTY_ID, 'reversible', 'mailbox-incarnation')
    await runtime.onPtyExit(PTY_ID, 0, 'mailbox-incarnation', { providerExitObserved: true })
    settleStop(true)
    await runtime.syncWindowGraph(1, graph(null))
    await Promise.resolve()
    expect(settled).not.toHaveBeenCalled()

    await runtime.syncWindowGraph(1, { tabs: [], leaves: [] })
    await expect(waiting).resolves.toMatchObject({ handle, status: 'exited', satisfied: true })
    db.close()
  })

  it('keeps a moved slept pane its handle and its exit wait pending', async () => {
    const { db, runtime, handle } = await sleptPane()
    const waiting = runtime.waitForTerminal(handle, { condition: 'exit', timeoutMs: 5_000 })
    const settled = vi.fn()
    void waiting.then(settled, settled)

    await runtime.syncWindowGraph(1, {
      tabs: [
        {
          tabId: MOVED_TAB_ID,
          worktreeId: WORKTREE_ID,
          title: 'Codex',
          activeLeafId: LEAF_ID,
          layout: null
        }
      ],
      leaves: [
        {
          tabId: MOVED_TAB_ID,
          worktreeId: WORKTREE_ID,
          leafId: LEAF_ID,
          paneRuntimeId: 1,
          ptyId: null
        }
      ]
    })
    await Promise.resolve()

    expect(settled).not.toHaveBeenCalled()
    expect(runtime.sleptAgentHandleForPane(`${MOVED_TAB_ID}:${LEAF_ID}`)).toBe(handle)
    db.close()
  })

  it('gives a worker start custody of the agent its wake resumed', async () => {
    const woken = await wakeForWorkerStart('carries the token')

    await expect(woken.resume).resolves.toEqual({
      sleptIncarnation: 'pty-mailbox:mailbox-incarnation',
      resumedIncarnation: 'pty-woken:woken-incarnation'
    })
    expect(woken.runtime.getTerminalProcessIncarnation(woken.handle)).toBe(
      'pty-woken:woken-incarnation'
    )
    woken.db.close()
  })

  it('gives a worker start no custody of a foreign process that connected in the pane', async () => {
    const woken = await wakeForWorkerStart('lacks the token')

    await expect(woken.resume).rejects.toMatchObject({ code: 'worker_identity_changed' })
    // Refused although the handle does reach that process now: reaching it proves nothing.
    expect(woken.runtime.getTerminalProcessIncarnation(woken.handle)).toBe(
      'pty-woken:woken-incarnation'
    )
    woken.db.close()
  })

  it('lets a start that joins a wake after its agent connected take no custody', async () => {
    const slept = await sleptPane()
    const { runtime, handle, db } = slept
    const stopped = 'pty-mailbox:mailbox-incarnation'
    // The failed attempt's custody of the stopped process, which a same-session retry reserves.
    const retried = startedDispatch(db)
    db.prepareStartingWorkerAuthority({
      dispatchId: retried.dispatch.id,
      handle,
      paneKey: PANE_KEY,
      processIncarnation: stopped,
      hostScope: LOCAL_HOST,
      worktreeId: WORKTREE_ID,
      setupState: 'not_applicable',
      effects: [],
      terminalOwnership: 'created'
    })
    db.markWorkerDispatchReady(retried.dispatch.id)
    db.settleWorkerReport({
      taskId: retried.task.id,
      dispatchId: retried.dispatch.id,
      outcome: 'failed',
      result: 'worker failed'
    })
    const row = db.getWorkerTerminalResourceByOwner(retried.dispatch.id)!
    let joined: ReturnType<typeof wakeReusedSleptAgent> | undefined
    runtime.setNotifier(
      wakeNotifier(async (_worktreeId, _paneKey, _prepareOnly, launchToken) => {
        registerBoundPty(runtime, WOKEN_PTY_ID, WORKTREE_ID, null, {
          tabId: TAB_ID,
          leafId: LEAF_ID,
          incarnationId: 'woken-incarnation',
          ...(launchToken ? { agentLaunchAuthority: { launchToken, launchAgent: 'codex' } } : {})
        })
        slept.rows = [statusRow({ receivedAt: 2 })]
        await runtime.syncWindowGraph(1, graph(WOKEN_PTY_ID))
        // A second start arrives now: the agent is connected, the shared wake not yet settled.
        joined = wakeReusedSleptAgent(
          runtime,
          { structuredSession: null, terminalHandle: handle },
          false,
          5_000
        )
        runtime.onPtyData(WOKEN_PTY_ID, '\x1b]0;Codex done\x07', 1)
        await runtime.serializeMainTerminalBuffer(WOKEN_PTY_ID)
        return true
      })
    )

    await expect(
      wakeReusedSleptAgent(
        runtime,
        { structuredSession: null, terminalHandle: handle },
        false,
        5_000
      )
    ).resolves.toEqual({
      sleptIncarnation: stopped,
      resumedIncarnation: 'pty-woken:woken-incarnation'
    })
    // The joiner never saw the slept process, so it carries no resume to inherit custody by.
    const late = await joined
    expect(late).toBeNull()

    // Its same-session bind, given that, refuses: the reserved row stays on the stopped process.
    const retry = startedDispatch(db)
    const pin = {
      resourceId: row.id,
      ownerDispatchId: retried.dispatch.id,
      handle,
      paneKey: PANE_KEY,
      processIncarnation: stopped,
      hostScope: LOCAL_HOST,
      worktreeId: WORKTREE_ID
    }
    reserveRetainedSessionOfRetry(db, pin, retry.dispatch.id, null)
    expect(() =>
      db.prepareStartingWorkerAuthority({
        dispatchId: retry.dispatch.id,
        handle,
        paneKey: PANE_KEY,
        processIncarnation: 'pty-woken:woken-incarnation',
        hostScope: LOCAL_HOST,
        worktreeId: WORKTREE_ID,
        setupState: 'not_applicable',
        effects: [],
        terminalOwnership: 'external',
        sleptResume: late,
        retainedSessionOfRetry: pin
      })
    ).toThrow(expect.objectContaining({ code: 'worker_identity_changed' }))
    expect(db.getWorkerTerminalResource(row.id)).toMatchObject({
      owner_dispatch_id: retry.dispatch.id,
      process_incarnation: stopped
    })
    expect(db.getDispatchContextById(retry.dispatch.id)?.assignee_handle).toBeNull()
    db.close()
  })
})

/** A worker start's wake of a reused slept agent, through the real wake. The pane's resume either
 *  launches under the wake's launch token or, for `lacks the token`, a process the wake did not
 *  launch connects there instead. */
async function wakeForWorkerStart(resumed: 'carries the token' | 'lacks the token') {
  const slept = await sleptPane()
  const { runtime, handle } = slept
  runtime.setNotifier(
    wakeNotifier(async (_worktreeId, _paneKey, _prepareOnly, launchToken) => {
      const launch =
        resumed === 'carries the token' && launchToken
          ? { agentLaunchAuthority: { launchToken, launchAgent: 'codex' } }
          : {}
      registerBoundPty(runtime, WOKEN_PTY_ID, WORKTREE_ID, null, {
        tabId: TAB_ID,
        leafId: LEAF_ID,
        incarnationId: 'woken-incarnation',
        ...launch
      })
      slept.rows = [statusRow({ receivedAt: 2 })]
      await runtime.syncWindowGraph(1, graph(WOKEN_PTY_ID))
      runtime.onPtyData(WOKEN_PTY_ID, '\x1b]0;Codex done\x07', 1)
      await runtime.serializeMainTerminalBuffer(WOKEN_PTY_ID)
      return true
    })
  )
  const resume = wakeReusedSleptAgent(
    runtime,
    { structuredSession: null, terminalHandle: handle },
    false,
    5_000
  )
  return { db: slept.db, runtime, handle, resume }
}

/** A starting worker Dispatch in the harness's database. */
function startedDispatch(db: ReturnType<typeof createDatabase>) {
  return db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskSpec: 'Reply PONG',
    taskRunId: 'run_legacy_local',
    startOptions: {}
  })
}

/** An idle agent pane that Agent Sleep stopped: main marked the exact process, and the pane has none. */
async function sleptPane(outputBeforeSleep?: string) {
  const db = createDatabase('orca-slept-wake-')
  const slept: { db: typeof db; rows: AgentStatusIpcPayload[] } = { db, rows: [] }
  const { runtime } = await createRuntime(db, { getAgentStatusSnapshotForPane: () => slept.rows })
  await driveToLiveIdle(runtime)
  if (outputBeforeSleep) {
    runtime.onPtyData(PTY_ID, outputBeforeSleep, 1)
  }
  const handle = runtime.getTerminalHandleForPaneKey(PANE_KEY)!
  slept.rows = [statusRow({ receivedAt: 1, paneSleep: { ptyId: PTY_ID } })]
  const settleStop = runtime.intentionalPtyStops.mark(PTY_ID, 'reversible', 'mailbox-incarnation')
  await runtime.onPtyExit(PTY_ID, 0, 'mailbox-incarnation', { providerExitObserved: true })
  settleStop(true)
  await runtime.syncWindowGraph(1, graph(null))
  expect(runtime.sleptAgentHandleForPane(PANE_KEY)).toBe(handle)
  return Object.assign(slept, { runtime, handle })
}

/** The sleep record the window saved for the pane, naming the handle it slept under. */
function saveSleepRecord(
  runtime: Awaited<ReturnType<typeof sleptPane>>['runtime'],
  handle: string
) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the window-owned harness has no session store; these are the members that load a host's records.
  const internals = runtime as unknown as {
    watchSleepingMail: () => void
    sleepingRecordIndex: {
      refresh: (host: string, records: Record<string, unknown>, changed: () => void) => void
    }
  }
  internals.watchSleepingMail()
  internals.sleepingRecordIndex.refresh(
    'saved',
    {
      [PANE_KEY]: {
        paneKey: PANE_KEY,
        tabId: TAB_ID,
        worktreeId: WORKTREE_ID,
        agent: 'codex',
        origin: 'worktree-sleep',
        state: 'done',
        prompt: '',
        providerSession: { key: 'session_id', id: 'slept-session' },
        capturedAt: 1,
        updatedAt: 1,
        terminalHandle: handle
      }
    },
    () => {}
  )
}

/** A slept agent the window has not mounted is listed and shown under its handle, and an act on it
 *  resumes it once, in its own pane, under the same handle. */
async function expectListedThenWokenInPlace(slept: Awaited<ReturnType<typeof sleptPane>>) {
  const { runtime, handle } = slept
  const listed = (await runtime.listTerminals()).terminals.filter((t) => t.handle === handle)
  expect(listed).toEqual([
    expect.objectContaining({ tabId: TAB_ID, leafId: LEAF_ID, connected: true, writable: true })
  ])
  await expect(runtime.showTerminal(handle)).resolves.toMatchObject({ handle, writable: true })
  const spawnedAs: (string | null)[] = []
  const resume = vi.fn(async () => {
    const name = runtime.sleptPaneHandleForSpawn(PANE_KEY)
    spawnedAs.push(name)
    registerBoundPty(runtime, WOKEN_PTY_ID, WORKTREE_ID, null, {
      tabId: TAB_ID,
      leafId: LEAF_ID,
      incarnationId: 'woken-incarnation'
    })
    if (name) {
      runtime.registerPreAllocatedHandleForPty(WOKEN_PTY_ID, name)
    }
    slept.rows = [statusRow({ receivedAt: 2 })]
    await runtime.syncWindowGraph(1, graph(WOKEN_PTY_ID))
    runtime.onPtyData(WOKEN_PTY_ID, '\x1b]0;Codex done\x07', 1)
    await runtime.serializeMainTerminalBuffer(WOKEN_PTY_ID)
    return true
  })
  runtime.setNotifier(wakeNotifier(resume))

  await expect(runtime.wakeSleptAgentHandle(handle, { timeoutMs: 5_000 })).resolves.toBe(handle)
  expect(resume).toHaveBeenCalledTimes(1)
  expect(spawnedAs).toEqual([handle])
  expect(runtime.getTerminalHandleForPaneKey(PANE_KEY)).toBe(handle)
}

/** A pane status row; the slept-pane paths read only paneKey, receivedAt and paneSleep from it. */
function statusRow(
  fields: Pick<AgentStatusIpcPayload, 'receivedAt' | 'paneSleep'>
): AgentStatusIpcPayload {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the slept-pane paths under test read only paneKey, receivedAt and paneSleep.
  return { paneKey: PANE_KEY, ...fields } as AgentStatusIpcPayload
}

/** A notifier whose only live member is the pane resume; every other notification is a no-op. */
function wakeNotifier(
  resumeSleepingAgents: RuntimeNotifier['resumeSleepingAgents']
): RuntimeNotifier {
  const members: Partial<RuntimeNotifier> = { resumeSleepingAgents }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every member the runtime calls is either resumeSleepingAgents or answered by a no-op stub.
  return new Proxy(members, {
    get: (_target, key) => (key === 'resumeSleepingAgents' ? resumeSleepingAgents : vi.fn())
  }) as RuntimeNotifier
}
