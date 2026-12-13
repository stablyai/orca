import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createSessionCallerHarness,
  idOf,
  WORKER_HANDLE,
  orchestrationRequest,
  resultOf,
  type SessionCallerHarness
} from './session.test-fixture'

const hostRef = vi.hoisted((): { current: unknown } => ({ current: null }))
vi.mock(
  '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  () => ({
    getStructuredAgentSessionHost: () => hostRef.current,
    onStructuredAgentSessionHostChanged: () => () => {}
  })
)

const NIGHTLY = 'automation:nightly'
// A valid automation id, and a valid stable pane leaf.
const UUID_LEAF_PANE = 'tab_worker:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

describe('headless automation coordinator', () => {
  let h: SessionCallerHarness

  beforeEach(() => {
    h = createSessionCallerHarness(hostRef)
    // The runtime's own lookups, not the fixture's stubs, must bind an automation caller by its address.
    vi.mocked(h.runtime.getTerminalPaneKey).mockRestore()
    vi.mocked(h.runtime.getLiveTerminalPaneKey).mockRestore()
    const paneKey = h.runtime.getTerminalPaneKey.bind(h.runtime)
    const terminalPane = (handle: string) =>
      handle === WORKER_HANDLE ? UUID_LEAF_PANE : paneKey(handle)
    vi.spyOn(h.runtime, 'getTerminalPaneKey').mockImplementation(terminalPane)
    vi.spyOn(h.runtime, 'getLiveTerminalPaneKey').mockImplementation(terminalPane)
  })

  afterEach(() => {
    h.close()
    vi.restoreAllMocks()
  })

  const call = (method: string, params: Record<string, unknown>) =>
    h.dispatch(orchestrationRequest(method, params))

  it('creates a Run bound to the automation address and reads its inbox', async () => {
    const { run } = resultOf(
      await call('orchestration.runCreate', { objective: 'x', from: NIGHTLY })
    )
    expect(run).toMatchObject({ coordinator_handle: NIGHTLY })
    const runId = idOf(run)

    const { task } = resultOf(
      await call('orchestration.taskCreate', {
        spec: 'work',
        callerTerminalHandle: NIGHTLY
      })
    )
    expect(task).toMatchObject({ run_id: runId })

    const checked = resultOf(await call('orchestration.check', { terminal: NIGHTLY }))
    expect(checked).toMatchObject({ runId, count: 0 })
  })

  it('keeps each automation id fenced to its own Run', async () => {
    const own = idOf(
      resultOf(
        await call('orchestration.runCreate', {
          objective: 'a',
          from: NIGHTLY
        })
      ).run
    )
    await call('orchestration.runCreate', {
      objective: 'b',
      from: 'automation:other'
    })
    const other = await call('orchestration.check', {
      terminal: 'automation:other',
      run: own
    })
    expect(other).toMatchObject({
      ok: false,
      error: { code: 'consumer_fenced' }
    })
  })

  it('keeps a UUID-shaped automation id apart from the terminal pane with that leaf', async () => {
    // The terminal's pane leaf is this UUID; matching by parsed leaf would hand the terminal this Run.
    const leaf = UUID_LEAF_PANE.slice(UUID_LEAF_PANE.indexOf(':') + 1)
    const run = idOf(
      resultOf(
        await call('orchestration.runCreate', { objective: 'u', from: `automation:${leaf}` })
      ).run
    )
    const terminal = await call('orchestration.check', { terminal: WORKER_HANDLE })
    expect(terminal).not.toMatchObject({ ok: true, result: { runId: run } })
  })

  it('refuses a malformed automation address before any effect', async () => {
    const response = await call('orchestration.runCreate', {
      objective: 'x',
      from: 'automation:1bad'
    })
    expect(response).toMatchObject({
      ok: false,
      error: { code: 'invalid_argument' }
    })
    const { runs } = resultOf(await call('orchestration.runList', {}))
    expect(runs).toEqual([expect.objectContaining({ legacy: 1 })])
  })

  it('refuses worker placements that need the caller workspace', async () => {
    for (const worktree of [undefined, 'current', 'new-child']) {
      const response = await call('orchestration.workerStart', {
        spec: 'noop',
        from: NIGHTLY,
        agent: 'pi',
        ...(worktree ? { worktree } : {})
      })
      expect(response).toMatchObject({
        ok: false,
        error: {
          code: 'invalid_argument',
          message: expect.stringContaining('no workspace')
        }
      })
    }
  })
})
